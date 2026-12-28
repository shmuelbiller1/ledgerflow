import type { Transaction, ChartAccount } from '../../types';
import { commonWords } from '../../locales/areas/common';

import React, { useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { displayDimensionName } from '../../lib/dimensionUtils';
import { categoryChoices } from '../../lib/accountChoices';
import { motion } from 'motion/react';
import { Clipboard, X } from 'lucide-react';
import AsyncButton from '../ui/AsyncButton';
import { transactionsWords } from '../../locales/areas/transactions';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';

interface SelectionBarProps {
  selectedCount: number;
  totalAmount: number;
  avgAmount: number;
  onCopy: () => void;
  onClear: () => void;
  onBulkUpdate: (updates: Partial<Transaction> & { accountId?: string; labels?: Record<string, string> }) => void | Promise<unknown>;
  accounts: ChartAccount[];
  formatCurrency: (cents: number, currency: string) => string;
  /** PREV-1: another bulk save is running; Apply and Set wait for it (the typed text stays). */
  busy?: boolean;
}

export default function SelectionBar({ 
  selectedCount, 
  totalAmount, 
  onCopy, 
  onClear,
  onBulkUpdate,
  accounts,
  formatCurrency,
  busy = false,
}: SelectionBarProps) {
  const t = useArea(transactionsWords);
  const bookCurrency = useBookCurrency();
  // categories only (no bank accounts), the most used first; applied on Enter or Apply, never while typing
  const choices = useLedgerStore(state => categoryChoices(accounts, state.transactions));
  const [text, setText] = useState('');
  const typed = text.trim().toLowerCase();
  const pick = choices.find(c => c.label.toLowerCase() === typed || c.value === text)
    || choices.find(c => accounts.find(a => a.id === c.value)?.name.toLowerCase() === typed);
  const match = pick ? accounts.find(a => a.id === pick.value) : undefined;
  // the typed account stays if the save was refused (the save already said why)
  const [accountBusy, setAccountBusy] = useState(false);
  const apply = () => {
    if (!match || accountBusy || busy) return; // one save at a time
    setAccountBusy(true);
    // `false` is a press skipped while another bulk save ran: nothing was saved, so the text stays
    void Promise.resolve(onBulkUpdate({ accountId: match.id })).then(ran => { if (ran !== false) setText(''); }, () => undefined).finally(() => setAccountBusy(false));
  };
  // EU-E2: "Set label" — one label and its value on every selected entry (through the same bulk save and Undo)
  const labelDefs = (useAuthStore(state => state.getCurrentWorkspace()?.dimensions) || []).filter(d => d.id !== 'category');
  const nodes = useLedgerStore(state => state.dimensionNodes) || [];
  const [labelId, setLabelId] = useState('');
  const [valueText, setValueText] = useState('');
  const chosenLabel = labelDefs.find(d => d.id === labelId) || labelDefs[0];
  const labelValues = nodes.filter(n => n.dimensionId === chosenLabel?.id && n.status !== 'archived');
  const typedValue = valueText.trim();
  const valueId = labelValues.find(n => n.description.toLowerCase() === typedValue.toLowerCase())?.id || typedValue;
  const [labelBusy, setLabelBusy] = useState(false);
  /** the typed value stays until the save went through (a refused save already said why); one save at a time */
  const applyLabel = () => {
    if (!chosenLabel || !valueId || labelBusy || busy) return;
    setLabelBusy(true);
    void Promise.resolve(onBulkUpdate({ labels: { [chosenLabel.id]: valueId } }))
      .then(ran => { if (ran !== false) setValueText(''); }, () => undefined)
      .finally(() => setLabelBusy(false));
  };
  return (
    <motion.div 
      initial={{ y: 100 }}
      animate={{ y: 0 }}
      exit={{ y: 100 }}
      className="fixed bottom-12 md:bottom-14 left-1/2 -translate-x-1/2 w-[95vw] md:w-auto overflow-x-auto bg-[var(--contrast-bg)] text-[var(--contrast-fg)] pl-4 md:pl-8 pr-3 md:pr-4 py-3 md:py-4 rounded-xl shadow-[0_32px_64px_-16px_rgba(0,0,0,0.8)] flex flex-wrap md:flex-nowrap items-center gap-4 md:gap-8 z-[200] border border-white/20 no-scrollbar"
    >
      <div className="flex items-center gap-6 border-r border-[var(--line)] pr-8">
        <div className="flex flex-col">
          <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{t('selectionBar.selectionVector')}</span>
          <span className="text-sm font-black">{t('selectionBar.transactions', { count: selectedCount })}</span>
        </div>
        <div className="flex flex-col">
          <span className="text-xs font-black text-[var(--muted)] uppercase tracking-widest">{t('selectionBar.netValue')}</span>
          <span className="text-sm font-black font-mono tabular-nums">
            {formatCurrency(totalAmount, bookCurrency)}
          </span>
        </div>
      </div>
      
      <div className="flex items-center gap-3">
        <div className="relative">
          <input aria-label={t('selectionBar.bulkCategorize')}
            list="selection-bulk-account"
            placeholder={t('selectionBar.bulkCategorize2')}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } }}
            className="input-field w-48 bg-[var(--contrast-bg)] text-xs font-medium uppercase tracking-wider px-4 py-2.5 rounded-xl border-none outline-none text-[var(--faint)] hover:text-[var(--contrast-fg)] transition-all focus:ring-1 focus:ring-[var(--focus)] placeholder:text-[var(--muted)]"
          />
          <datalist id="selection-bulk-account">
            {choices.map(c => (
              <option key={c.value} value={c.label} />
            ))}
          </datalist>
        </div>
        {/* one filled button per bar: Apply is the one the selection exists for, Set label beside it */}
        <AsyncButton type="button" onClick={apply} loading={accountBusy} disabled={!match || busy} className="h-8 px-3" aria-label={t('selectionBar.apply')} loadingText={commonWords.t('loading')}>
          {t('selectionBar.apply')}
        </AsyncButton>
        
        {chosenLabel && (
          <div className="flex items-center gap-2 border-l border-[var(--line)] pl-3">
            <select aria-label={t('selectionBar.labelSet')} value={chosenLabel.id} onChange={e => setLabelId(e.target.value)}
              className="input-field bg-[var(--surface)] text-xs font-medium px-2 py-2.5 rounded-xl text-[var(--faint)]">
              {labelDefs.map(d => <option key={d.id} value={d.id}>{displayDimensionName(d)}</option>)}
            </select>
            <input aria-label={t('selectionBar.setLabel')} list="selection-label-values" placeholder={t('selectionBar.setLabel2')} value={valueText}
              onChange={e => setValueText(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applyLabel(); } }}
              className="input-field w-36 bg-[var(--surface)] text-xs font-medium px-3 py-2.5 rounded-xl outline-none text-[var(--faint)] focus:ring-1 focus:ring-[var(--focus)] placeholder:text-[var(--muted)]" />
            <datalist id="selection-label-values">
              {labelValues.map(n => <option key={n.id} value={n.description} />)}
            </datalist>
            <AsyncButton type="button" variant="secondary" onClick={applyLabel} loading={labelBusy} disabled={!typedValue || busy} className="h-8 px-3" aria-label={t('selectionBar.set')} loadingText={commonWords.t('loading')}>
              {t('selectionBar.set')}
            </AsyncButton>
          </div>
        )}
        <button type="button" aria-label={t('selectionBar.copyText')} onClick={onCopy} className="p-2.5 hover:brightness-95 rounded-full text-[var(--faint)] hover:text-[var(--contrast-fg)] transition-colors" title={t('selectionBar.copyText')}>
          <Clipboard aria-hidden="true" size={16} />
        </button>
        <button type="button" aria-label={t('selectionBar.clearSelection')} onClick={onClear} className="p-2.5 hover:brightness-95 rounded-full text-[var(--faint)] hover:text-[var(--contrast-fg)] transition-colors ml-2" title={t('selectionBar.clearSelection')}>
          <X aria-hidden="true" size={16} />
        </button>
      </div>
    </motion.div>
  );
}
