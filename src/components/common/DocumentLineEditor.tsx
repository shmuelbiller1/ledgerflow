import { RowTable } from '../ui/RowTable';
import { MoneyInput } from '../ui/MoneyInput';
import { itemDocumentDefaultsOf, type DocumentDefaults } from '../../lib/documentDefaults';
import { bundleInvoiceLines, isBundle } from '../../lib/itemBundles';
import { displayDimensionName } from '../../lib/dimensionUtils';
import { useState } from 'react';
import type { ReactNode } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { billItemProblem } from '../../lib/billStock';
import {
  findInventoryItem,
  lineAmountCents,
  setLineDescription,
  taxCodeToFillFromItem,
} from '../../lib/invoiceLines';
import { cn, formatCurrency } from '../../lib/utils';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { goodsCentsOf } from '../../areas/sales/domain/shippingPrice';
import { ShippingNote } from '../../areas/sales/ui/ShippingNote';
import { cataloguePricer } from '../../lib/cataloguePrice';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { toast } from 'sonner';
import type { ChartAccount, DimensionDefinition, EntityMetadata, InventoryItem } from '../../types';
import { effectiveRate, taxPercentShown, taxPercentStored, type TaxCode, type TaxTreatment } from '../../areas/tax/domain/taxCodes';
import { isLineTaxMarked } from '../../areas/tax/domain/lineTax';
import { BudgetLeft } from './BudgetLeft';
import { DimensionValueActions, InlineAddDimensionAxis } from './DimensionValueActions';
import { LineLabels } from './LineLabels';
import { LineSerialFields } from './LineSerialFields';
import { LineUnitNote } from './LineUnitNote';
import { useAccountRanking, useBillLineTexts, useItemRanking } from '../../hooks/useBestFirst';
import { commonWords } from '../../locales/areas/common';
import { useArea } from '../../locales/useArea';

interface LineBase {
  id: string;
  description: string;
  accountId: string;
  amountCents: number;
  itemId?: string;
  dimensions?: Record<string, string>;
}

export interface InvoiceEditorLine extends LineBase {
  quantity: number;
  rateCents: number;
  taxRate?: number;
  unitCostCents?: number;
  serialNumbers?: string[];
  lotNumber?: string;
  metadata?: EntityMetadata;
}

export interface BillEditorLine extends LineBase {
  quantity?: number;
  exchangeRate?: number;
  /** Line-level purchase tax (AI #3, item 7). */
  taxRate?: number;
  taxAmountCents?: number;
  taxCodeId?: string;
  taxTreatment?: TaxTreatment;
  landedCost?: boolean;
  orderLine?: number;
  orderQuantity?: number;
}

export interface JournalEditorLine extends LineBase {
  accountName: string;
  debit: number;
  credit: number;
  quantity?: number;
  class?: string;
  location?: string;
  project?: string;
}

export type DocumentEditorLine = InvoiceEditorLine | BillEditorLine | JournalEditorLine;

function isInvoiceLine(line: DocumentEditorLine): line is InvoiceEditorLine {
  return 'rateCents' in line && typeof line.rateCents === 'number' && typeof line.quantity === 'number';
}

function isJournalLine(line: DocumentEditorLine): line is JournalEditorLine {
  return 'debit' in line && 'credit' in line;
}

const NO_ITEMS: InventoryItem[] = [];

interface DocumentLineEditorProps<T extends DocumentEditorLine> {
  side: 'invoice' | 'bill' | 'journal';
  lines: T[];
  onChange: React.Dispatch<React.SetStateAction<T[]>>;
  createLine: () => T;
  accounts: ChartAccount[];
  currency: string;
  date: string;
  inventoryItems?: InventoryItem[];
  fieldErrors?: Record<string, string>;
  /** Invoice-only item pricing and tax-code autofill. */
  customerId?: string;
  taxCodeIds?: string[];
  /** Purchase tax codes offered on each bill line (bill-only). */
  taxCodes?: TaxCode[];
  onTaxCodeFill?: (taxCodeId: string) => void;
  fillDefaults?: (line: T, defaults: DocumentDefaults) => T;
  onFieldEdit?: (lineId: string, field: string) => void;
  /** Invoice-only: lines that took their price from the catalogue (line id → item id). */
  onItemsPriced?: (lines: Record<string, string>) => void;
  /** Invoice-only: the price list a line's price comes from, said under it. */
  priceListOf?: (line: T) => string | undefined;
  /** Invoice-only: the code on the invoice, which can open a price list. */
  priceCode?: string;
  /** Bill-only: whose earlier lines are offered first. */
  vendorId?: string;
  /** Bill-only budget conversion and duplicate-document exclusion. */
  workspaceCurrency?: string;
  exchangeRate?: number;
  documentId?: string;
  /** The existing repeat-last action stays beside the Add button. */
  repeatAction?: ReactNode;
  /** Journal-only dimension toggle and columns. */
  showDimensions?: boolean;
  onShowDimensionsChange?: (show: boolean) => void;
  dimensionsShown?: boolean;
  activeDimensions?: DimensionDefinition[];
}

function EditorFieldError({ id, errors }: { id: string; errors: Record<string, string> }) {
  return errors[id]
    ? <p id={`${id}-error`} role="alert" className="text-xs text-[var(--neg)] mt-1">{errors[id]}</p>
    : null;
}

/**
 * A-214: the shared invoice/bill line editor. Invoice lines keep quantity × rate; bill lines keep
 * their direct amount, stock units and budget context. Save/posting code remains in each modal.
 */
export default function DocumentLineEditor<T extends DocumentEditorLine>({
  side,
  lines,
  onChange,
  createLine,
  accounts,
  currency,
  date,
  inventoryItems = [],
  fieldErrors = {},
  customerId,
  vendorId,
  taxCodeIds = [],
  taxCodes = [],
  onTaxCodeFill,
  fillDefaults = line => line,
  onFieldEdit,
  priceListOf,
  priceCode,
  onItemsPriced,
  workspaceCurrency = currency,
  exchangeRate = 1,
  documentId,
  repeatAction,
  showDimensions = false,
  onShowDimensionsChange,
  dimensionsShown = false,
  activeDimensions = [],
}: DocumentLineEditorProps<T>) {
  const t = useArea(commonWords);
  const invoice = side === 'invoice';
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes || []);
  const accountRanking = useAccountRanking(accounts);
  const itemRanking = useItemRanking(side === 'invoice' ? inventoryItems : NO_ITEMS, customerId, lines);
  const billTexts = useBillLineTexts(vendorId, side === 'bill');
  const [rateInvalid, setRateInvalid] = useState<Record<string, boolean>>({});
  const setRateBad = (lineId: string, bad: boolean) => setRateInvalid(prev => (Boolean(prev[lineId]) === bad ? prev : { ...prev, [lineId]: bad }));
  /** Updates a single line functionally by stable `line.id` (ignoring completions for deleted lines) or fallback index. */
  const updateAt = (index: number, update: (line: T) => T, lineId?: string) => {
    onChange(prev => {
      if (lineId !== undefined) {
        const idIdx = prev.findIndex(item => item.id === lineId);
        if (idIdx < 0) return prev;
        return prev.map((line, i) => (i === idIdx ? update(line) : line));
      }
      return prev.map((line, i) => (i === index ? update(line) : line));
    });
  };
  /** Reorders an invoice or bill line up or down by one position. */
  const moveLine = (index: number, offset: -1 | 1) => {
    onChange(prev => {
      const destination = index + offset;
      if (destination < 0 || destination >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[destination]] = [next[destination], next[index]];
      return next;
    });
  };
  const money = (cents: number) => formatCurrency(cents, currency);

  if (side === 'journal') {
    const totalDebit = lines.reduce((sum, l) => sum + (isJournalLine(l) ? l.debit || 0 : 0), 0);
    const totalCredit = lines.reduce((sum, l) => sum + (isJournalLine(l) ? l.credit || 0 : 0), 0);
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-[var(--text)] uppercase tracking-widest">{t('documentLineEditor.entryLines')}</h3>
          <div className="flex flex-wrap items-center gap-4">
            <label htmlFor="je-show-dim" className="flex items-center gap-2 cursor-pointer">
              <input
                id="je-show-dim"
                type="checkbox"
                checked={showDimensions}
                onChange={e => onShowDimensionsChange?.(e.target.checked)}
                className="rounded border-[var(--line)] text-[var(--brass-text)] focus:ring-[var(--focus)]"
              />
              <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{t('documentLineEditor.showLabels')}</span>
            </label>
            <InlineAddDimensionAxis onAdded={() => onShowDimensionsChange?.(true)} />
            <button
              type="button"
              onClick={() => onChange(prev => [...prev, createLine()])}
              className="btn-quiet min-h-11 px-2 text-xs font-bold"
              aria-label={t('documentLineEditor.addLine')}
            >
              <Plus size={14} /> {t('documentLineEditor.addLine')}
            </button>
          </div>
        </div>

        <div className="border border-[var(--line)] rounded-xl overflow-hidden overflow-x-auto custom-scrollbar">
          <RowTable
caption={t('documentLineEditor.journalEntryLines')}
captionClassName={"sr-only"}
tableClassName={"w-full border-collapse text-sm min-w-[600px]"}
headRowClassName={''}
headerRowClassName={"text-left border-b border-[var(--line)] bg-[var(--ink)]/50"}
bodyClassName={"divide-y divide-[var(--line)]"}
rows={lines.flatMap((line, idx) => { if (!isJournalLine(line)) return [];
                const matchedAcc = accounts.find(a => a.id === line.accountId);
return [{ line, idx, matchedAcc }]; })}
rowKey={({ line }) => line.id}
rowHeaderClassName={'font-normal text-start'}
rowClassName={"group hover:bg-[var(--ink)]/50 transition-colors"}
footer={<><tr className="bg-[var(--ink)]/50 font-bold">
                <td className="p-4 text-right uppercase tracking-widest text-xs text-[var(--muted)]" colSpan={dimensionsShown ? 1 + activeDimensions.length : 1}>{t('documentLineEditor.totals')}</td>
                <td className="p-4 text-right font-mono text-[var(--text)] tabular-nums">{money(totalDebit)}</td>
                <td className="p-4 text-right font-mono text-[var(--text)] tabular-nums">{money(totalCredit)}</td>
                <td></td>
              </tr></>}
columns={[
{ header: t('documentLineEditor.account'), headClassName: "p-3.5 font-bold text-[var(--muted)] uppercase tracking-widest text-xs", className: "p-2.5", cell: ({ line, idx, matchedAcc }) => (<div className="relative">
                        <input
                          required
                          id={`je-line-acc-${idx}`}
                          aria-label={t('documentLineEditor.accountLine', { idx: idx + 1 })}
                          list={`je-account-${idx}`}
                          value={matchedAcc ? `${matchedAcc.code} - ${matchedAcc.name}` : line.accountId || ''}
                          onChange={e => {
                            const acc = accounts.find(a => `${a.code} - ${a.name}` === e.target.value || a.id === e.target.value);
                            updateAt(idx, current => ({
                              ...current,
                              accountId: acc ? acc.id : e.target.value,
                              accountName: acc?.name || '',
                            }) as T);
                          }}
                          placeholder={t('documentLineEditor.selectAccount')}
                          className="input-field w-full min-h-11 px-3 py-2 bg-transparent border-none focus:ring-0 font-bold text-[var(--text)] min-w-[150px]"
                        />
                        <datalist id={`je-account-${idx}`}>
                          {(() => { const best = accountRanking.rankedFor(line.description); return best.accounts.map(acc => (
                            <option key={acc.id} value={`${acc.code} - ${acc.name}`} data-suggested={acc.id === best.guessId ? 'true' : undefined}>{acc.name}</option>
                          )); })()}
                        </datalist>
                      </div>) },
...(dimensionsShown ? activeDimensions.map((dim) => ({key: dim.id, header: displayDimensionName(dim), headClassName: cn('p-3.5 font-bold text-[var(--muted)] uppercase tracking-widest text-xs', dim.isWorld && 'text-[var(--brass-text)]'), className: "p-2.5 align-top", cell: ({ line, idx }: { line: T; idx: number }) => { const dimKey = dim.id.toLowerCase();
                      const dimValue = line.dimensions && dimKey in line.dimensions
                        ? line.dimensions[dimKey]
                        : ((line as unknown as Record<string, string>)[dimKey] || '');
                      const listId = `je-dim-list-${dim.id}-${idx}`;
                      const knownNodes = dimensionNodes.filter(n => n.dimensionId === dim.id && n.status !== 'archived');
                      const setJournalDim = (val: string, preserveRealProject = false) =>
                        updateAt(
                          idx,
                          current => {
                            const existingProjectRef = (current as { project?: string }).project?.trim();
                            const matchedProject = preserveRealProject && dimKey === 'project' && existingProjectRef
                              ? (useLedgerStore.getState().projects || []).find(
                                  p => p.id === existingProjectRef || p.name.trim().toLowerCase() === existingProjectRef.toLowerCase(),
                                )
                              : undefined;
                            return {
                              ...current,
                              ...(dimKey === 'class'
                                ? { class: val }
                                : dimKey === 'location'
                                  ? { location: val }
                                  : dimKey === 'project'
                                    ? { project: matchedProject ? matchedProject.id : val }
                                    : {}),
                              dimensions: {
                                ...(current.dimensions || {}),
                                [dimKey]: val,
                              },
                            } as T;
                          },
                          line.id,
                        );
return (<div className="relative">
                            <input
                              id={`je-dim-${dim.id}-${idx}`}
                              list={listId}
                              aria-label={t('documentLineEditor.line', { displayDimensionName: displayDimensionName(dim), idx: idx + 1 })}
                              value={dimValue}
                              onChange={e => setJournalDim(e.target.value)}
                              placeholder={t('documentLineEditor.select', { displayDimensionName: displayDimensionName(dim) })}
                              className="input-field w-full min-h-11 px-3 py-2 bg-[var(--ink)]/50 border border-transparent rounded-lg focus:bg-[var(--surface)] focus:border-[var(--line)] font-bold min-w-[120px] text-[var(--text)]"
                            />
                            <datalist id={listId}>
                              {knownNodes.map(n => (
                                <option key={n.id} value={n.id}>{n.description}</option>
                              ))}
                            </datalist>
                            <DimensionValueActions
                              dimensionId={dim.id}
                              dimensionName={displayDimensionName(dim)}
                              value={dimValue}
                              lineNumber={idx + 1}
                              onSelectNode={node => setJournalDim(node.id, true)}
                              onRenamed={node => { if (dimValue) setJournalDim(node.id, true); }}
                            />
                          </div>); } })) : []),
...((['debit', 'credit'] as const).map((side) => ({key: side, header: side === 'debit' ? t('documentLineEditor.debit') : t('documentLineEditor.credit'), headClassName: "p-3.5 font-bold text-[var(--muted)] uppercase tracking-widest text-xs text-right w-32", className: "p-2.5", cell: ({ line, idx }: { line: T; idx: number }) => { if (!isJournalLine(line)) return null; const isDebit = side === 'debit';
                      const sideValue = isDebit ? line.debit : line.credit;
return (<MoneyInput
                            id={`je-line-${side}-${idx}`}
                            currency={currency}
                            value={sideValue}
                            emptyWhenZero
                            ariaLabel={isDebit ? t('documentLineEditor.debitAmountLine', { idx: idx + 1 }) : t('documentLineEditor.creditAmountLine', { idx: idx + 1 })}
                            placeholder="0.00"
                            className="w-full min-h-11 px-3 py-2 bg-[var(--ink)]/50 border border-transparent rounded-lg focus:bg-[var(--surface)] focus:border-[var(--line)] text-right font-mono font-bold text-[var(--text)]"
                            onChange={cents => {
                              updateAt(idx, current => {
                                if (!isJournalLine(current)) return current;
                                const nextDebit = isDebit ? cents : (cents > 0 ? 0 : current.debit);
                                const nextCredit = isDebit ? (cents > 0 ? 0 : current.credit) : cents;
                                return {
                                  ...current,
                                  debit: nextDebit,
                                  credit: nextCredit,
                                  amountCents: nextDebit > 0 ? nextDebit : -nextCredit,
                                } as T;
                              });
                            }}
                          />); } }))),
{ header: <span className="sr-only">{t('documentLineEditor.actions')}</span>, headClassName: "p-3.5 w-12", className: "p-2.5 text-center", cell: ({ line: _line, idx }) => (<button
                        type="button"
                        aria-label={t('documentLineEditor.removeLine', { idx: idx + 1 })}
                        onClick={() => {
                          onChange(prev => (prev.length <= 2 ? prev : prev.filter((_, i) => i !== idx)));
                        }}
                        className="btn-quiet btn-icon"
                      >
                        <Trash2 size={16} />
                      </button>) }
]}
/>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className={invoice ? 'flex flex-wrap gap-2 items-center justify-between' : 'flex items-center justify-between'}>
        <h3 className="micro-label">{invoice ? t('documentLineEditor.lineItems') : t('documentLineEditor.expenseAllocation')}</h3>
        {repeatAction}
        <button
          type="button"
          aria-label={invoice ? undefined : t('documentLineEditor.addSplitExpense')}
          onClick={() => onChange(prev => [...prev, createLine()])}
          className="btn-tonal min-h-11 px-4 py-2 text-xs font-medium uppercase tracking-wider"
        >
          <Plus size={14} />
          {invoice ? t('documentLineEditor.addItem') : t('documentLineEditor.addSplit')}
        </button>
      </div>

      <div className="space-y-3">
        {lines.map((line, idx) => (
          <div
            key={line.id}
            className={invoice
              ? 'grid grid-cols-12 gap-3 items-end bg-[var(--ink)] p-4 rounded-xl border border-[var(--line)]'
              : 'grid grid-cols-12 gap-3 md:gap-4 items-end bg-[var(--ink)] p-3 sm:p-4 rounded-2xl sm:rounded-xl border border-[var(--line)]'}
          >
            <div className={`${invoice ? 'col-span-12 md:col-span-4' : 'col-span-12 md:col-span-5'} min-w-0 space-y-1`}>
              <label htmlFor={`${invoice ? 'inv-item' : 'bill-split'}-desc-${idx}`} className={`text-xs font-bold ${invoice ? 'text-[var(--faint)]' : 'text-[var(--muted)]'} uppercase`}>
                {invoice ? t('documentLineEditor.itemDescription') : t('documentLineEditor.description')}
              </label>
              {invoice ? (
                <div className="relative">
                  <input
                    id={`inv-item-desc-${idx}`}
                    aria-invalid={Boolean(fieldErrors[`inv-item-desc-${idx}`])}
                    aria-describedby={fieldErrors[`inv-item-desc-${idx}`] ? `inv-item-desc-${idx}-error` : undefined}
                    type="text"
                    list={`invoice-inventory-list-${idx}`}
                    value={line.description}
                    onChange={event => {
                      if (!isInvoiceLine(line)) return;
                      const text = event.target.value;
                      const item = findInventoryItem(inventoryItems, text);
                      // the catalogue is priced in the books' currency: another document's price is worked out at its rate
                      // (0 while it has none), unless the customer has a price list in that currency
                      const pricer = cataloguePricer(useAuthStore.getState().getCurrentWorkspace()?.priceLists, customerId, workspaceCurrency, { currency, rate: exchangeRate, date, code: priceCode, goodsCents: goodsCentsOf(lines.filter(isInvoiceLine), inventoryItems, line.id) });
                      // BF-03: a bundle becomes its parts, each a line of its own, `count` bundles (this line's quantity)
                      let parts: InvoiceEditorLine[] = [];
                      if (item && isBundle(item)) {
                        const count = Number(line.quantity);
                        const auth = useAuthStore.getState();
                        const listComplete = !useLedgerStore.getState().truncatedCollections?.inventory
                          && ((auth.isGuest && !auth.user) || Boolean(useDataNeedsStore.getState().loaded.inventory));
                        if (!Number.isInteger(count) || count < 1) {
                          toast.error(t('documentLineEditor.bundleSetQuantityWholeNumber', { name: item.name }));
                          return;
                        }
                        if (!listComplete) {
                          toast.error(t('documentLineEditor.bundleItemListNotComplete', { name: item.name }));
                          return;
                        }
                        // each part keeps the account this line was given, as choosing a single item does
                        const fresh = () => {
                          const next = createLine() as unknown as InvoiceEditorLine;
                          return line.accountId ? { ...next, accountId: line.accountId } : next;
                        };
                        parts = bundleInvoiceLines(item, count, inventoryItems, fresh, pricer);
                      }
                      if (parts.length) {
                        onItemsPriced?.(Object.fromEntries(parts.flatMap(part => { const partItem = findInventoryItem(inventoryItems, part.description); return partItem ? [[part.id, partItem.id]] : []; })));
                        onChange(prev => [...prev.slice(0, idx), ...(parts as unknown as T[]), ...prev.slice(idx + 1)]);
                        return;
                      }
                      const hints = itemDocumentDefaultsOf(item);
                      const fillCode = taxCodeToFillFromItem(line.itemId, item ? { id: item.id, defaultTaxCodeId: hints.taxCodeId } : undefined, taxCodeIds);
                      const updated = setLineDescription(
                        line,
                        text,
                        inventoryItems,
                        pricer,
                      );
                      updateAt(idx, current => fillDefaults({ ...current, ...updated } as T, hints));
                      if (item) onItemsPriced?.({ [line.id]: item.id });
                      if (fillCode) onTaxCodeFill?.(fillCode);
                    }}
                    placeholder={t('documentLineEditor.serviceProduct')}
                    className="input-field w-full min-h-11 px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl outline-none focus:ring-2 focus:ring-[var(--line)]"
                  />
                  <EditorFieldError id={`inv-item-desc-${idx}`} errors={fieldErrors} />
                  <datalist id={`invoice-inventory-list-${idx}`}>
                    {itemRanking.items.map(item => (
                      <option key={item.id} value={item.name} data-suggested={item.id === itemRanking.guessId ? 'true' : undefined}>{item.sku ? `[${item.sku}] ` : ''}{item.name} · {formatCurrency(item.unitPriceCents, workspaceCurrency)} {t('documentLineEditor.stock', { quantityAtHand: item.quantityAtHand })}</option>
                    ))}
                  </datalist>
                </div>
              ) : (
                <input
                  id={`bill-split-desc-${idx}`}
                  type="text"
                  list={billTexts.length > 0 ? 'bill-line-texts' : undefined}
                  aria-invalid={Boolean(fieldErrors[`bill-split-desc-${idx}`])}
                  aria-describedby={fieldErrors[`bill-split-desc-${idx}`] ? `bill-split-desc-${idx}-error` : undefined}
                  value={line.description}
                  onChange={event => updateAt(idx, current => ({ ...current, description: event.target.value }) as T)}
                  placeholder={t('documentLineEditor.whatWas')}
                  className="input-field w-full min-h-11 px-4 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl outline-none focus:ring-2 focus:ring-[var(--line)]"
                />
              )}
              {!invoice && <EditorFieldError id={`bill-split-desc-${idx}`} errors={fieldErrors} />}
              {invoice && idx === 0 && inventoryItems.length === 0 && (
                <p className="text-xs text-[var(--muted)]">{t('documentLineEditor.noItemsYetAddProducts')}</p>
              )}
            </div>

            {invoice && isInvoiceLine(line) && (
              <>
                <div className="col-span-6 md:col-span-2 min-w-0 space-y-1">
                  <label htmlFor={`inv-item-qty-${idx}`} className="text-xs font-bold text-[var(--faint)] uppercase">{t('documentLineEditor.qty')}</label>
                  <input
                    id={`inv-item-qty-${idx}`}
                    aria-invalid={Boolean(fieldErrors[`inv-item-qty-${idx}`])}
                    aria-describedby={fieldErrors[`inv-item-qty-${idx}`] ? `inv-item-qty-${idx}-error` : undefined}
                    type="number"
                    step="0.01"
                    min="0"
                    value={line.quantity}
                    onChange={event => {
                      const quantity = Number.parseFloat(event.target.value || '0');
                      updateAt(idx, current => ({ ...current, quantity, amountCents: lineAmountCents(quantity, isInvoiceLine(current) ? current.rateCents : 0) }) as T);
                    }}
                    className="input-field w-full min-h-11 px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl outline-none focus:ring-2 focus:ring-[var(--line)] font-mono"
                  />
                  <EditorFieldError id={`inv-item-qty-${idx}`} errors={fieldErrors} />
                  <LineUnitNote quantity={line.quantity} itemId={line.itemId} description={line.description} items={inventoryItems} />
                </div>
                <div className="col-span-6 md:col-span-2 min-w-0 space-y-1">
                  <label htmlFor={`inv-item-rate-${idx}`} className="text-xs font-bold text-[var(--faint)] uppercase">{t('documentLineEditor.rate', { currency })}</label>
                  <MoneyInput
                    id={`inv-item-rate-${idx}`}
                    currency={currency}
                    value={line.rateCents}
                    min={0}
                    invalid={Boolean(fieldErrors[`inv-item-rate-${idx}`]) || Boolean(rateInvalid[line.id])}
                    ariaDescribedBy={fieldErrors[`inv-item-rate-${idx}`] || rateInvalid[line.id] ? `inv-item-rate-${idx}-error` : undefined}
                    className="w-full min-h-11 px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl outline-none focus:ring-2 focus:ring-[var(--line)] font-mono"
                    onChange={rateCents => { onFieldEdit?.(line.id, 'price'); updateAt(idx, current => ({ ...current, rateCents, amountCents: lineAmountCents(current.quantity || 0, rateCents) }) as T); }}
                    onInvalidChange={bad => setRateBad(line.id, bad)}
                  />
                  {rateInvalid[line.id]
                    ? <p id={`inv-item-rate-${idx}-error`} role="alert" className="text-xs text-[var(--neg)] mt-1">{t('documentLineEditor.enterValidAmount')}</p>
                    : <EditorFieldError id={`inv-item-rate-${idx}`} errors={fieldErrors} />}
                </div>
              </>
            )}

            <div className={`${invoice ? 'col-span-12 md:col-span-2' : 'col-span-12 md:col-span-3'} min-w-0 space-y-1`}>
              <label htmlFor={`${invoice ? 'inv-item' : 'bill-split'}-acc-${idx}`} className={`text-xs font-bold ${invoice ? 'text-[var(--faint)]' : 'text-[var(--muted)]'} uppercase`}>
                {invoice ? t('documentLineEditor.incomeAccount') : t('documentLineEditor.expenseAccount')}
              </label>
              {invoice ? (
                <div className="relative">
                  <input
                    id={`inv-item-acc-${idx}`}
                    aria-invalid={Boolean(fieldErrors[`inv-item-acc-${idx}`])}
                    aria-describedby={fieldErrors[`inv-item-acc-${idx}`] ? `inv-item-acc-${idx}-error` : undefined}
                    list={`invoice-account-${idx}`}
                    value={accounts.find(account => account.id === line.accountId)?.name || line.accountId || ''}
                    onChange={event => {
                      const account = accounts.find(candidate => candidate.name === event.target.value || candidate.id === event.target.value);
                      onFieldEdit?.(line.id, 'account');
                      updateAt(idx, current => ({ ...current, accountId: account ? account.id : event.target.value }) as T);
                    }}
                    placeholder={t('documentLineEditor.typeSelectAccount')}
                    className="input-field w-full min-h-11 px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl outline-none focus:ring-2 focus:ring-[var(--line)]"
                  />
                  <EditorFieldError id={`inv-item-acc-${idx}`} errors={fieldErrors} />
                  <datalist id={`invoice-account-${idx}`}>
                    {(() => { const best = accountRanking.rankedFor(line.description); return best.accounts.map(account => <option key={account.id} value={account.name} data-suggested={account.id === best.guessId ? 'true' : undefined} />); })()}
                  </datalist>
                </div>
              ) : (
                <>
                  <select
                    id={`bill-split-acc-${idx}`}
                    aria-invalid={Boolean(fieldErrors[`bill-split-acc-${idx}`])}
                    aria-describedby={fieldErrors[`bill-split-acc-${idx}`] ? `bill-split-acc-${idx}-error` : undefined}
                    value={line.accountId}
                    onChange={event => { onFieldEdit?.(line.id, 'account'); updateAt(idx, current => ({ ...current, accountId: event.target.value }) as T); }}
                    className="input-field w-full min-h-11 px-4 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl outline-none focus:ring-2 focus:ring-[var(--line)]"
                  >
                    <option value="">{t('documentLineEditor.selectAccount2')}</option>
                    {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
                  </select>
                  <EditorFieldError id={`bill-split-acc-${idx}`} errors={fieldErrors} />
                  <BudgetLeft
                    accountId={line.accountId}
                    date={date}
                    addingCents={convertMinorUnits(lines.filter(other => other.accountId === line.accountId).reduce((sum, other) => sum + other.amountCents, 0), currency === workspaceCurrency ? 1 : exchangeRate || 1, currency, workspaceCurrency)}
                    excludeDocumentId={documentId}
                    currency={workspaceCurrency}
                  />
                </>
              )}
            </div>

            {invoice && isInvoiceLine(line) ? (
              <div className="col-span-10 md:col-span-1 space-y-1 flex flex-col justify-end">
                <div className="px-2 py-2 text-right font-mono font-bold text-[var(--text)] border border-transparent tabular-nums">
                  {money(line.amountCents)}
                </div>
              </div>
            ) : !invoice ? (
              <div className="col-span-8 md:col-span-3 min-w-0 space-y-1">
                <label htmlFor={`bill-split-amount-${idx}`} className="text-xs font-bold text-[var(--muted)] uppercase">{t('documentLineEditor.amount', { currency })}</label>
                <MoneyInput
                  id={`bill-split-amount-${idx}`}
                  currency={currency}
                  value={line.amountCents}
                  invalid={Boolean(fieldErrors[`bill-split-amount-${idx}`])}
                  ariaDescribedBy={fieldErrors[`bill-split-amount-${idx}`] ? `bill-split-amount-${idx}-error` : undefined}
                  className="w-full min-h-11 px-4 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl outline-none focus:ring-2 focus:ring-[var(--line)] font-mono tabular-nums"
                  onChange={amountCents => updateAt(idx, current => ({ ...current, amountCents }) as T)}
                />
                <EditorFieldError id={`bill-split-amount-${idx}`} errors={fieldErrors} />
              </div>
            ) : null}

            <div className={invoice ? 'col-span-2 md:col-span-1 pb-1' : 'col-span-4 md:col-span-1 pb-1 flex justify-end'}>
              <button
                type="button"
                aria-label={invoice ? t('documentLineEditor.removeLine', { idx: idx + 1 }) : t('documentLineEditor.removeSplitLine', { idx: idx + 1 })}
                title={invoice ? t('documentLineEditor.removeLine', { idx: idx + 1 }) : t('documentLineEditor.removeSplitLine', { idx: idx + 1 })}
                onClick={() => onChange(prev => prev.filter((_, i) => i !== idx))}
                className="btn-quiet btn-icon"
              >
                <Trash2 size={18} />
              </button>
            </div>
            {priceListOf?.(line) && <p className="col-span-12 -mt-1 text-xs text-[var(--muted)]">{t('documentLineEditor.fromPriceList')} <bdi>{priceListOf(line)}</bdi></p>}
            {invoice && isInvoiceLine(line) && <ShippingNote line={line} lines={lines.filter(isInvoiceLine)} items={inventoryItems} currency={currency} home={workspaceCurrency} rate={exchangeRate} className="col-span-12 -mt-1 text-xs text-[var(--muted)]" />}

            {invoice && isInvoiceLine(line) && line.itemId && (
              <LineSerialFields
                index={idx}
                quantity={line.quantity}
                serialNumbers={line.serialNumbers}
                lotNumber={line.lotNumber}
                onChange={patch => updateAt(idx, current => ({ ...current, ...patch }) as T, line.id)}
              />
            )}

            {!invoice && inventoryItems.length > 0 && (
              <div className="col-span-12 flex flex-wrap items-end gap-3 text-xs">
                <label className="flex flex-col gap-1 w-full sm:w-auto text-[var(--muted)]">{t('documentLineEditor.stockItemOptional')}
                  <select
                    aria-label={t('documentLineEditor.stockItemLine', { idx: idx + 1 })}
                    value={line.itemId || ''}
                    onChange={event => {
                      const itemId = event.target.value;
                      const item = inventoryItems.find(item => item.id === itemId);
                      const defaults = itemDocumentDefaultsOf(item);
                      updateAt(idx, current => fillDefaults({ ...current, itemId: itemId || undefined, ...(itemId ? {} : { quantity: undefined }) } as T, defaults));
                      if (itemId !== line.itemId && defaults.taxCodeId && taxCodeIds.includes(defaults.taxCodeId)) onTaxCodeFill?.(defaults.taxCodeId);
                    }}
                    className="input-field w-full sm:w-auto min-h-11 px-3 py-1.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl"
                  >
                    <option value="">{t('documentLineEditor.none')}</option>
                    {inventoryItems.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </select>
                </label>
                {line.itemId && (
                  <div className="flex flex-col gap-1 w-full sm:w-auto text-[var(--muted)]">
                    <label htmlFor={`bill-split-units-${idx}`}>{t('documentLineEditor.units')}</label>
                    <input
                      id={`bill-split-units-${idx}`}
                      aria-label={t('documentLineEditor.unitsLine', { idx: idx + 1 })}
                      type="number"
                      min="0"
                      step="any"
                      value={line.quantity ?? ''}
                      aria-invalid={Boolean(fieldErrors[`bill-split-units-${idx}`])}
                      aria-describedby={fieldErrors[`bill-split-units-${idx}`] ? `bill-split-units-${idx}-error` : undefined}
                      onChange={event => updateAt(idx, current => ({
                        ...current,
                        quantity: event.target.value === '' ? undefined : Number(event.target.value),
                      }) as T)}
                      className="input-field w-full sm:w-24 min-h-11 px-3 py-1.5 bg-[var(--surface)] border border-[var(--line)] rounded-xl font-mono"
                    />
                    <EditorFieldError id={`bill-split-units-${idx}`} errors={fieldErrors} />
                    <LineUnitNote quantity={line.quantity} itemId={line.itemId} items={inventoryItems} />
                  </div>
                )}
                {line.itemId && <span className="pb-2 w-full sm:w-auto text-[var(--muted)]">{billItemProblem(line) || t('documentLineEditor.postsInventoryUnitsComeBill')}</span>}
                {!line.itemId && lines.some(candidate => candidate.itemId) && (
                  <label className="flex items-center gap-2 pb-2 min-h-11 text-[var(--muted)]">
                    <input
                      type="checkbox"
                      checked={Boolean('landedCost' in line && line.landedCost)}
                      aria-label={t('documentLineEditor.spreadLineOverItems', { idx: idx + 1 })}
                      onChange={event => updateAt(idx, current => ({ ...current, landedCost: event.target.checked || undefined }) as T)}
                    />
                    {t('documentLineEditor.spreadOverItemsFreightDuty')}
                  </label>
                )}
              </div>
            )}

            {!invoice && (
              <div className="col-span-12 grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-dashed border-[var(--line)] p-3">
                <div className="min-w-0 space-y-1">
                  <label htmlFor={`bill-split-tax-code-${idx}`} className="text-xs font-bold text-[var(--muted)] uppercase">{t('documentLineEditor.lineTaxCode')}</label>
                  {(() => {
                    const marked = isLineTaxMarked(line);
                    const codeId = 'taxCodeId' in line && line.taxCodeId ? line.taxCodeId : '';
                    const value = !marked ? '' : codeId || ('taxTreatment' in line && line.taxTreatment === 'out_of_scope') ? codeId || '__none__' : '__custom__';
                    return (
                      <select
                        id={`bill-split-tax-code-${idx}`}
                        value={value}
                        onChange={event => {
                          const nextValue = event.target.value;
                          onFieldEdit?.(line.id, 'tax');
                          if (nextValue === '' || nextValue === '__custom__') {
                            updateAt(idx, current => {
                              const next = { ...current } as Record<string, unknown>;
                              delete next.taxCodeId; delete next.taxRate; delete next.taxAmountCents; delete next.taxTreatment;
                              return next as T;
                            });
                            return;
                          }
                          if (nextValue === '__none__') {
                            updateAt(idx, current => ({ ...current, taxCodeId: undefined, taxRate: 0, taxAmountCents: 0, taxTreatment: 'out_of_scope' as TaxTreatment }) as T);
                            return;
                          }
                          const code = taxCodes.find(candidate => candidate.id === nextValue);
                          updateAt(idx, current => {
                            const next = { ...current } as Record<string, unknown>;
                            delete next.taxAmountCents; delete next.taxRate;
                            return { ...next, taxCodeId: nextValue, taxTreatment: code?.treatment || 'standard' } as T;
                          });
                        }}
                        className="input-field w-full min-h-11 px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl outline-none focus:ring-2 focus:ring-[var(--line)]"
                      >
                        <option value="">{t('documentLineEditor.useBillTax')}</option>
                        <option value="__none__">{t('documentLineEditor.noTaxLine')}</option>
                        {value === '__custom__' && <option value="__custom__">{t('documentLineEditor.customTaxRate')}</option>}
                        {taxCodes.map(code => <option key={code.id} value={code.id}>{code.name}</option>)}
                      </select>
                    );
                  })()}
                </div>
                <div className="min-w-0 space-y-1">
                  <label htmlFor={`bill-split-tax-rate-${idx}`} className="text-xs font-bold text-[var(--muted)] uppercase">{t('documentLineEditor.lineTaxRate')}</label>
                  <input
                    id={`bill-split-tax-rate-${idx}`}
                    type="number"
                    step="0.001"
                    min="0"
                    max="100"
                    value={(() => {
                      if ('taxRate' in line && line.taxRate !== undefined) return taxPercentShown(line.taxRate);
                      const code = taxCodes.find(candidate => candidate.id === ('taxCodeId' in line ? line.taxCodeId : undefined));
                      return code ? taxPercentShown(effectiveRate(code.components)) : '';
                    })()}
                    onChange={event => {
                      const pct = Number.parseFloat(event.target.value || '0');
                      onFieldEdit?.(line.id, 'tax');
                      updateAt(idx, current => ({ ...current, taxRate: pct > 0 ? taxPercentStored(pct) : 0, taxAmountCents: undefined }) as T);
                    }}
                    placeholder={t('documentLineEditor.auto')}
                    className="input-field w-full min-h-11 px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl outline-none focus:ring-2 focus:ring-[var(--line)] font-mono"
                  />
                </div>
                <div className="min-w-0 space-y-1">
                  <label htmlFor={`bill-split-tax-amount-${idx}`} className="text-xs font-bold text-[var(--muted)] uppercase">{t('documentLineEditor.lineTaxAmount', { currency })}</label>
                  <MoneyInput
                    id={`bill-split-tax-amount-${idx}`}
                    currency={currency}
                    value={'taxAmountCents' in line && line.taxAmountCents !== undefined ? line.taxAmountCents : 0}
                    min={0}
                    className="w-full min-h-11 px-3 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl outline-none focus:ring-2 focus:ring-[var(--line)] font-mono tabular-nums"
                    onChange={taxAmountCents => { onFieldEdit?.(line.id, 'tax'); updateAt(idx, current => ({ ...current, taxAmountCents }) as T); }}
                  />
                </div>
              </div>
            )}

            <div className="col-span-12">
              <LineLabels
                value={line.dimensions}
                lineNumber={idx + 1}
                accountId={line.accountId}
                date={date}
                onChange={dimensions => updateAt(idx, current => ({ ...current, dimensions }) as T, line.id)}
                onPatch={(dimId, text) => {
                  onFieldEdit?.(line.id, `label:${dimId.toLowerCase()}`);
                  updateAt(
                    idx,
                    current => {
                      const nextDims = { ...(current.dimensions || {}) };
                      const key = dimId.toLowerCase();
                      if (text.trim()) nextDims[key] = text;
                      else delete nextDims[key];
                      return { ...current, dimensions: nextDims } as T;
                    },
                    line.id,
                  );
                }}
              />
            </div>

            <div className="col-span-12 flex justify-end gap-1" aria-label={t('documentLineEditor.lineOrder', { idx: idx + 1 })}>
              <button
                type="button"
                aria-label={t('documentLineEditor.moveLineUp', { idx: idx + 1 })}
                title={t('documentLineEditor.moveLineUp', { idx: idx + 1 })}
                disabled={idx === 0}
                onClick={() => moveLine(idx, -1)}
                className="btn-quiet btn-icon disabled:opacity-100"
              >
                <ArrowUp size={18} />
              </button>
              <button
                type="button"
                aria-label={t('documentLineEditor.moveLineDown', { idx: idx + 1 })}
                title={t('documentLineEditor.moveLineDown', { idx: idx + 1 })}
                disabled={idx === lines.length - 1}
                onClick={() => moveLine(idx, 1)}
                className="btn-quiet btn-icon disabled:opacity-100"
              >
                <ArrowDown size={18} />
              </button>
            </div>
          </div>
        ))}
      </div>
      {billTexts.length > 0 && <datalist id="bill-line-texts">{billTexts.map(text => <option key={text} value={text} />)}</datalist>}
    </div>
  );
}
