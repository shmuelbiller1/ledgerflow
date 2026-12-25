import { currencySign } from '../../lib/currencySign';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { TruthEngine } from '../../modules/integrity/TruthEngine';
import React, { useEffect, useState, useRef, useId } from 'react';
import { Transaction, TransactionLine, ChartAccount, Project } from '../../types';
import { Plus, Trash2, Save, X, AlertCircle, Layers } from 'lucide-react';
import { motion } from 'motion/react';
import { amountStep, cn, formatCurrency, minorToMajor, parseAmountToCents, resolveAccountName } from '../../lib/utils';
import { DEFAULT_WORKSPACE_DIMENSIONS, getLineDimension } from '../../lib/dimensionUtils';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { DimensionValueActions, InlineAddDimensionAxis } from '../common/DimensionValueActions';
import {
  buildTransactionLineDimensionPatch,
  normalizeDimensionsMap,
  resolveWorkspaceProjectId,
} from '../../lib/dimensionNodeActions';
import { Labelled } from '../ui/Labelled';
import { useAccountRanking } from '../../hooks/useBestFirst';
import { transactionsWords } from '../../locales/areas/transactions';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { percentOf } from '../../lib/percentBar';
import { entryCurrencyTotal } from '../../lib/txFilters';
import { useBookCurrency } from '../../hooks/useBookCurrency';

/** Assigns deterministic React keys to repeated split lines even when lines lack explicit IDs. */
function withOccurrenceKeys<T>(items: readonly T[], identity: (item: T) => string) {
  const occurrences = new Map<string, number>();
  return items.map(item => {
    const content = identity(item);
    const occurrence = occurrences.get(content) ?? 0;
    occurrences.set(content, occurrence + 1);
    return { item, key: JSON.stringify([content, occurrence]) };
  });
}

interface SplitEditorProps {
  transaction: Transaction;
  accounts: ChartAccount[];
  projects: Project[];
  onSave: (lines: TransactionLine[]) => void;
  onClose: () => void;
}

/** Modal editor for splitting a transaction across multiple accounts and dimension labels. */
export default function SplitEditor({
  transaction,
  accounts,
  projects,
  onSave,
  onClose
}: SplitEditorProps) {
  const t = useArea(transactionsWords);
  const editorId = useId();
  const bookCurrency = useBookCurrency();
  // the lines are in the entry's own currency, so the total they must add up to is too
  const currency = transaction.currency || bookCurrency;
  const entryTotalCents = entryCurrencyTotal(transaction, bookCurrency);
  const accountRanking = useAccountRanking(accounts);
  const workspaceDimensions = useAuthStore(s => s.getCurrentWorkspace()?.dimensions);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes || []);
  const storeClasses = useLedgerStore(s => s.classes || []);
  const storeLocations = useLedgerStore(s => s.locations || []);
  const configuredAxes = (workspaceDimensions && workspaceDimensions.length > 0
    ? workspaceDimensions
    : DEFAULT_WORKSPACE_DIMENSIONS
  ).filter(d => d.id !== 'category');
  const [lines, setLines] = useState<TransactionLine[]>(
    transaction.lines?.length > 0 
      ? [...transaction.lines] 
      : [{ accountId: '', accountName: '', amountCents: entryTotalCents }]
  );
  const [initialSignature] = useState(() => JSON.stringify(lines));
  const splitDirty = JSON.stringify(lines) !== initialSignature;
  const requestClose = useGuardedClose(splitDirty, t('splitEditor.splitTransaction'), onClose, true);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(requestClose, true);

  // UI-only keys are initialized once and survive changes to editable line fields.
  const [lineKeys, setLineKeys] = useState(() => withOccurrenceKeys(lines, line =>
    line.id || JSON.stringify([line.accountId, line.description, line.amountCents, line.project, line.class, line.location])
  ).map(({ key }) => `existing-${key}`));
  const nextLineKey = useRef(0);

  const totalCents = lines.reduce((sum, l) => sum + l.amountCents, 0);
  // an entry with both its sides adds up to nothing; one side on its own adds up to the entry's total
  const twoSided = transaction.lines?.some(l => l.amountCents > 0) && transaction.lines.some(l => l.amountCents < 0);
  const diff = (twoSided ? 0 : entryTotalCents) - totalCents;
  const isBalanced = diff === 0;

  const lineKeysRef = useRef(lineKeys);
  useEffect(() => {
    lineKeysRef.current = lineKeys;
  }, [lineKeys]);

  const addLine = () => {
    const key = `added-${nextLineKey.current++}`;
    const nextKeys = [...lineKeysRef.current, key];
    lineKeysRef.current = nextKeys;
    setLines(prev => [...prev, { accountId: '', accountName: '', amountCents: diff > 0 ? diff : 0 }]);
    setLineKeys(nextKeys);
  };

  const removeLine = (index: number) => {
    if (lines.length <= 1) return;
    const nextKeys = lineKeysRef.current.filter((_, i) => i !== index);
    lineKeysRef.current = nextKeys;
    setLines(prev => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
    setLineKeys(nextKeys);
  };

  /** Applies a functional or partial update to a split line, ignoring completions for deleted rows and recalculating amount only when quantity or unit price changes. */
  const updateLine = (
    index: number,
    updates: Partial<TransactionLine> | ((current: TransactionLine) => Partial<TransactionLine>),
    lineKey?: string,
  ) => {
    setLines(prev => {
      let targetIdx = index;
      if (lineKey !== undefined) {
        targetIdx = lineKeysRef.current.indexOf(lineKey);
        if (targetIdx < 0) return prev;
      }
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const current = prev[targetIdx];
      const patch = typeof updates === 'function' ? updates(current) : updates;
      const merged = { ...current, ...patch };
      const qtyEdited = patch.quantity !== undefined && patch.quantity !== current.quantity;
      const priceEdited = patch.unitPriceCents !== undefined && patch.unitPriceCents !== current.unitPriceCents;
      if (qtyEdited || priceEdited) {
        const q = patch.quantity ?? merged.quantity ?? 1;
        const p = patch.unitPriceCents ?? merged.unitPriceCents ?? 0;
        merged.amountCents = Math.round(q * p);
      }
      const next = [...prev];
      next[targetIdx] = merged;
      return next;
    });
  };

  const [expandedLineKey, setExpandedLineKey] = useState<string | null>(null);

  return (
    <div {...overlayDialogProps} className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <motion.div 
        initial={{ opacity: 0, scale: 0.95, y: 20 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        className="w-full max-w-5xl bg-[var(--ink)] rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[90dvh] border border-[var(--muted)]"
      >
        <div className="p-6 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]/50">
          <div>
            <h2 id={overlayTitleId} className="text-xl font-medium text-[var(--text)] tracking-tight flex items-center gap-2">
               <Layers aria-hidden="true" className="text-[var(--brass-text)]" size={20} />
               {t('splitEditor.splitTransactionLines')}
            </h2>
            <p className="text-xs text-[var(--muted)] mt-1 font-black uppercase tracking-[0.2em]">{transaction.description} • {formatCurrency(entryTotalCents, currency)}</p>
          </div>
          <button aria-label={t('splitEditor.close')} onClick={requestClose} className="dialog-close p-2 hover:bg-[var(--contrast-bg)] rounded-full transition-colors text-[var(--muted)] hover:text-[var(--contrast-fg)]"><X aria-hidden="true" size={20} /></button>
        </div>

        <div className="flex-1 overflow-auto p-4 md:p-6 space-y-4 custom-scrollbar bg-[var(--ink)]">
          <div className="min-w-[700px]">
            <div className="grid grid-cols-[1fr_150px_150px_100px_40px] gap-4 px-2 mb-2 text-xs font-black text-[var(--muted)] uppercase tracking-[0.3em]">
              <div>{t('splitEditor.accountItemDescription')}</div>
              <div>{t('splitEditor.quantityPrice')}</div>
              <div>{t('splitEditor.amountTotal')}</div>
              <div className="text-right">{t('splitEditor.split')}</div>
              <div></div>
            </div>

            <div className="space-y-3">
              {lines.map((line, idx) => (
                <div key={lineKeys[idx]} className="space-y-2">
                <div className={cn(
                  "grid grid-cols-[1fr_150px_150px_100px_40px] gap-4 items-center p-3 rounded-xl border border-[var(--line)] transition-all group",
                  expandedLineKey === lineKeys[idx] ? "bg-[var(--ink)]/40 border-[var(--brass)]" : "bg-[var(--surface)]/30 hover:bg-[var(--ink)]/20"
                )}>
                  <div className="flex flex-col gap-1">
                    <div className="relative">
                      <input 
                        aria-label={t('splitEditor.accountSplitLine', { idx: idx + 1 })}
                        list={`${editorId}-account-options-${idx}`}
                        value={resolveAccountName(accounts, line.accountId, line.accountName)}
                        onChange={(e) => {
                          const acc = accounts.find(a => a.name === e.target.value || a.id === e.target.value);
                          updateLine(idx, { accountId: acc ? acc.id : '', accountName: acc ? acc.name : e.target.value });
                        }}
                        placeholder={t('splitEditor.typeSelectAccount')}
                        className="input-field bg-transparent border-none outline-none font-bold text-sm text-[var(--text)] focus:text-[var(--brass-text)] transition-colors"
                      />
                      <datalist id={`${editorId}-account-options-${idx}`}>
                        {(() => { const best = accountRanking.rankedFor(line.description || transaction.description); return best.accounts.map(acc => (
                          <option key={acc.id} value={acc.name} data-suggested={acc.id === best.guessId ? 'true' : undefined}>{acc.code}</option>
                        )); })()}
                      </datalist>
                    </div>
                    <input 
                      aria-label={t('splitEditor.descriptionSplitLine', { idx: idx + 1 })}
                      type="text"
                      placeholder={t('splitEditor.lineItemDescriptionEG')}
                      value={line.description || ''}
                      onChange={(e) => updateLine(idx, { description: e.target.value })}
                      className="input-field bg-transparent border-none outline-none text-xs font-medium text-[var(--muted)] focus:text-[var(--brass-text)] placeholder:text-[var(--muted)]/30"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <input 
                      aria-label={t('splitEditor.quantitySplitLine', { idx: idx + 1 })}
                      type="number"
                      placeholder={t('splitEditor.qty')}
                      value={line.quantity || ''}
                      onChange={(e) => updateLine(idx, { quantity: Number.parseFloat(e.target.value) || 1 })}
                      className="input-field w-16 px-2 py-1.5 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-xs font-mono text-center text-[var(--muted)] focus:border-[var(--focus)] outline-none"
                    />
                    <span className="text-[var(--muted)] text-xs font-black uppercase">×</span>
                    <input 
                      aria-label={t('splitEditor.unitPriceSplitLine', { idx: idx + 1 })}
                      type="number"
                      placeholder={t('splitEditor.price')}
                      step={amountStep(currency)}
                      value={line.unitPriceCents ? minorToMajor(line.unitPriceCents, currency) : ''}
                      onChange={(e) => updateLine(idx, { unitPriceCents: TruthEngine.parseAmountToCents(e.target.value || '0', currency) })}
                      className="input-field w-20 px-2 py-1.5 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-xs font-mono text-right text-[var(--muted)] focus:border-[var(--focus)] outline-none"
                    />
                  </div>

                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)] font-mono text-xs opacity-50">{currencySign(currency)}</span>
                    <input 
                      aria-label={t('splitEditor.amountSplitLine', { idx: idx + 1 })}
                      type="number"
                      step={amountStep(currency)}
                      value={minorToMajor(line.amountCents, currency)}
                      onChange={(e) => {
                        // MU-01: minor units of the transaction's own currency
                        updateLine(idx, { amountCents: parseAmountToCents(e.target.value, { currency }) });
                      }}
                      className="input-field w-full pl-6 pr-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-sm font-mono text-right text-[var(--text)] focus:border-[var(--focus)] focus:ring-1 focus:ring-[var(--focus)] outline-none transition-all"
                    />
                  </div>

                  <div className="text-right font-mono text-xs font-black text-[var(--muted)] tabular-nums">
                    {(percentOf(line.amountCents, entryTotalCents || 1)).toFixed(1)}%
                  </div>

                  <div className="flex items-center gap-1">
                    <button 
                      aria-label={t('splitEditor.detailsSplitLine', { idx: idx + 1 })}
                      aria-expanded={expandedLineKey === lineKeys[idx]}
                      onClick={() => setExpandedLineKey(expandedLineKey === lineKeys[idx] ? null : lineKeys[idx])}
                      className={cn(
                        "p-2 rounded-lg transition-all",
                        expandedLineKey === lineKeys[idx] ? "bg-[var(--brass)] text-[var(--on-brass)]" : "text-[var(--muted)] hover:bg-[var(--ink)]"
                      )}
                    >
                      <Layers aria-hidden="true" size={14} />
                    </button>
                    <button 
                      aria-label={t('splitEditor.removeSplitLine', { idx: idx + 1 })}
                      onClick={() => removeLine(idx)}
                      className="text-[var(--muted)] hover:text-[var(--neg)] opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-all p-2 flex items-center justify-center hover:bg-[var(--neg)]/10 rounded-lg"
                    >
                      <Trash2 aria-hidden="true" size={16} />
                    </button>
                  </div>
                </div>

                {expandedLineKey === lineKeys[idx] && (
                  <motion.div 
                    initial={{ height: 0, opacity: 0 }}
                    animate={{ height: 'auto', opacity: 1 }}
                    className="overflow-hidden border-x border-b border-[var(--line)] rounded-b-2xl mx-2 p-4 bg-[var(--ink)]/10 flex flex-col gap-4"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                      {configuredAxes.map(axis => {
                        const rawVal = getLineDimension(line, transaction, axis.id, dimensionNodes);
                        const resolvedVal =
                          axis.id === 'project' && rawVal !== 'Unassigned'
                            ? projects.find(p => p.id === rawVal)?.name || rawVal
                            : rawVal;
                        const displayVal = resolvedVal === 'Unassigned' ? '' : resolvedVal;
                        const options = Array.from(new Set([
                          ...dimensionNodes
                            .filter(n => n.dimensionId === axis.id && n.status !== 'archived')
                            .map(n => n.description),
                          ...(axis.id === 'project' ? projects.map(p => p.name) : []),
                          ...(axis.id === 'class' ? storeClasses : []),
                          ...(axis.id === 'location' ? storeLocations : []),
                        ].filter(Boolean)));
                        const listId = `${editorId}-dim-options-${axis.id}-${idx}`;
                        return (
                          <div key={axis.id} className="space-y-1.5">
                            <label htmlFor={`${editorId}-dim-${axis.id}-${idx}`} className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">
                              {axis.name}
                            </label>
                            <div className="relative">
                              <input
                                id={`${editorId}-dim-${axis.id}-${idx}`}
                                list={listId}
                                aria-label={t('splitEditor.splitLine', { name: axis.name, idx: idx + 1 })}
                                value={displayVal}
                                onChange={e =>
                                  updateLine(
                                    idx,
                                    current =>
                                      buildTransactionLineDimensionPatch(
                                        current,
                                        axis.id,
                                        e.target.value,
                                        dimensionNodes,
                                        projects,
                                      ),
                                    lineKeys[idx],
                                  )
                                }
                                placeholder={t('exchangeDifferenceReview.typeSelect', { name: axis.name.toLowerCase() })}
                                className="input-field w-full px-4 py-2.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-bold text-[var(--text)] focus:text-[var(--brass-text)] outline-none"
                              />
                              <datalist id={listId}>
                                {options.map(opt => <option key={opt} value={opt} />)}
                              </datalist>
                              <DimensionValueActions
                                dimensionId={axis.id}
                                dimensionName={axis.name}
                                value={displayVal}
                                lineNumber={idx + 1}
                                onSelectNode={node =>
                                  updateLine(
                                    idx,
                                    current =>
                                      buildTransactionLineDimensionPatch(
                                        current,
                                        axis.id,
                                        node.id,
                                        useLedgerStore.getState().dimensionNodes,
                                        projects,
                                      ),
                                    lineKeys[idx],
                                  )
                                }
                                onRenamed={node =>
                                  updateLine(
                                    idx,
                                    current =>
                                      buildTransactionLineDimensionPatch(
                                        current,
                                        axis.id,
                                        node.id,
                                        useLedgerStore.getState().dimensionNodes,
                                        projects,
                                      ),
                                    lineKeys[idx],
                                  )
                                }
                              />
                            </div>
                          </div>
                        );
                      })}
                      <div className="sm:col-span-2 space-y-1.5">
                        <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-widest flex items-center justify-between" label={<>{fillNodes(t('splitEditor.customLabelsTags'), { separateComma: <span className="text-xs lowercase italic font-medium opacity-50">{t('splitEditor.separateComma')}</span> })}</>}>
                          <input 
                            type="text"
                            placeholder={t('splitEditor.eGOrganicOfficeSupplies')}
                            value={line.tags?.join(', ') || ''}
                            onChange={(e) => updateLine(idx, { tags: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })}
                            className="input-field w-full px-4 py-2.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-medium text-[var(--text)] focus:border-[var(--focus)] outline-none"
                          />
                        </Labelled>
                      </div>
                    </div>
                    <div>
                      <InlineAddDimensionAxis />
                    </div>
                  </motion.div>
                )}
              </div>
            ))}
          </div>

          <button 
            onClick={addLine}
            className="flex items-center gap-3 px-6 py-4 bg-[var(--surface)]/50 hover:bg-[var(--ink)]/50 text-[var(--brass-text)] rounded-xl text-xs font-black uppercase tracking-[0.2em] transition-all mt-6 w-full justify-center border border-dashed border-[var(--line)] group"
           aria-label={t('splitEditor.appendSplitLine')}>
            <Plus aria-hidden="true" size={16} className="group-hover:scale-125 transition-transform" />
            {t('splitEditor.appendSplitLine')}
          </button>
          </div>
        </div>

        <div className="p-4 md:p-6 border-t border-[var(--line)] bg-[var(--surface)] flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className={cn(
              "flex items-center gap-3 px-5 py-2.5 rounded-xl text-xs font-medium uppercase tracking-wider",
              isBalanced ? "bg-[var(--pos)]/10 text-[var(--pos)] border border-[var(--pos)]/30/20" : "bg-[var(--neg)]/10 text-[var(--neg)] border border-[var(--neg)]/30/20"
            )}>
              {isBalanced ? (
                <>
                  <div className="w-2 h-2 rounded-full bg-[var(--pos)] animate-pulse" />
                  {t('splitEditor.chainBalanced')}
                </>
              ) : (
                <>
                  <AlertCircle aria-hidden="true" size={14} className="animate-bounce" />
                  {t('splitEditor.discrepancy', { amount: formatCurrency(diff, currency) })}
                </>
              )}
            </div>
          </div>

          <div className="flex items-center gap-4">
            <button 
              onClick={requestClose} 
              className="px-6 py-2.5 text-xs font-black uppercase tracking-[0.2em] text-[var(--muted)] hover:text-[var(--text)] transition-all"
             aria-label={t('entryLinks.cancel')}>
              {t('entryLinks.cancel')}
            </button>
            <button 
              onClick={() => {
                const currentNodes = useLedgerStore.getState().dimensionNodes || [];
                onSave(lines.map(l => {
                  const normalizedDims = normalizeDimensionsMap(l.dimensions, currentNodes);
                  const resolvedProj =
                    l.project || normalizedDims?.project
                      ? resolveWorkspaceProjectId([l.project, normalizedDims?.project], projects, currentNodes)
                      : undefined;
                  const nextProject = resolvedProj ?? l.project;
                  if (normalizedDims === l.dimensions && nextProject === l.project) return l;
                  return {
                    ...l,
                    ...(nextProject !== l.project ? { project: nextProject } : {}),
                    ...(normalizedDims !== l.dimensions ? { dimensions: normalizedDims } : {}),
                  };
                }));
              }}
              disabled={!isBalanced || lines.some(l => !l.accountId)}
              className="btn-primary !px-10 flex items-center gap-3 disabled:opacity-30 disabled:grayscale transition-all shadow-[0_0_20px_rgba(26,115,232,0.2)]"
            >
              <Save aria-hidden="true" size={18} />
              {t('splitEditor.commitAtomicSplit')}
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
}
