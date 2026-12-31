import React, { useState, useRef } from 'react';
import { Search, X, Filter, DollarSign, Tag, Shield, Building, FolderKanban, HelpCircle, Sparkles, Clock } from 'lucide-react';
import { formatCurrency } from '../../lib/utils';
import { cn } from '../../lib/utils';
import { useTimeout } from '../../hooks/useTimeout';
import { uiWords } from '../../locales/areas/ui';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';

interface DeepSearchBarProps {
  value: string;
  onChange: (val: string) => void;
  metrics?: { count: number; totalExposure: number };
  placeholder?: string;
  className?: string;
  onSaveAsView?: () => void;
}

const SEARCH_OPERATORS = [
  { prefix: '> 500', get description() { return uiWords.t('deepSearchBar.amountGreaterThan500'); }, icon: DollarSign },
  { prefix: 'between 100 and 500', get description() { return uiWords.t('deepSearchBar.amountRangeFilter'); }, icon: DollarSign },
  { prefix: 'this month', get description() { return uiWords.t('deepSearchBar.currentCalendarMonth'); }, icon: Clock },
  { prefix: 'last 30 days', get description() { return uiWords.t('deepSearchBar.rolling30DayWindow'); }, icon: Clock },
  { prefix: 'q1', get description() { return uiWords.t('deepSearchBar.firstQuarterTransactions'); }, icon: Clock },
  { prefix: 'category: Meals', get description() { return uiWords.t('deepSearchBar.filterLineCategory'); }, icon: Tag },
  { prefix: 'account: Checking', get description() { return uiWords.t('deepSearchBar.filterAccountNameCode'); }, icon: Tag },
  { prefix: 'project: Alpha', get description() { return uiWords.t('deepSearchBar.filterProject'); }, icon: FolderKanban },
  { prefix: 'is:pending', get description() { return uiWords.t('deepSearchBar.pendingStatusEntries'); }, icon: Filter },
  { prefix: 'is:unbalanced', get description() { return uiWords.t('deepSearchBar.auditUnbalancedEntries'); }, icon: Shield },
  { prefix: 'starts with Apple', get description() { return uiWords.t('deepSearchBar.prefixMatch'); }, icon: Building },
  { prefix: 'top 10%', get description() { return uiWords.t('deepSearchBar.top10HighestTransactions'); }, icon: Sparkles },
  { prefix: '-tax', get description() { return uiWords.t('deepSearchBar.excludeNegativeKeyword'); }, icon: X },
];

export default function DeepSearchBar({ value, onChange, metrics, placeholder = uiWords.t('deepSearchBar.searchEntriesEG500'), className }: DeepSearchBarProps) {
  const t = useArea(uiWords);
  const bookCurrency = useBookCurrency();
  const [isFocused, setIsFocused] = useState(false);
  const [showHelper, setShowHelper] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const { setSafeTimeout } = useTimeout();

  const handleAppendOperator = (prefix: string) => {
    const nextVal = value ? `${value.trim()} ${prefix}` : prefix;
    onChange(nextVal);
    if (inputRef.current) {
      inputRef.current.focus();
    }
  };

  return (
    <div className={cn("relative w-full", className)}>
      <div 
        className={cn(
          "flex items-center gap-2.5 px-3.5 py-2 bg-[var(--surface-card)] border rounded-xl shadow-xs transition-all",
          isFocused 
            ? "border-[var(--brass)] ring-2 ring-[var(--brass)]/20 shadow-md bg-[var(--surface-elevated)]" 
            : "border-[var(--line)] hover:border-[var(--line-strong)]"
        )}
      >
        <Search aria-hidden="true" size={16} className={cn("shrink-0 transition-colors", isFocused ? "text-[var(--brass-text)]" : "text-[var(--muted)]")} />

        <input aria-label={placeholder || t('deepSearchBar.searchTransactions')}
          ref={inputRef}
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setSafeTimeout(() => setIsFocused(false), 200)}
          placeholder={placeholder}
          className="input-field w-full text-xs font-medium bg-transparent text-[var(--text)] placeholder-[var(--muted)] outline-none"
        />

        {value && (
          <button aria-label={t('deepSearchBar.clearSearch')}
            onClick={() => onChange('')}
            className="p-1 text-[var(--muted)] hover:text-[var(--text)] rounded-md hover:bg-[var(--line)]/50 transition-colors cursor-pointer"
          >
            <X aria-hidden="true" size={14} />
          </button>
        )}

        {value.trim() && metrics && (
          <div className="flex items-center gap-2 pl-2 border-l border-[var(--line)] shrink-0">
            <span className="text-xs font-bold text-[var(--brass-text)] bg-[var(--brass)]/15 px-2 py-0.5 rounded-md tabular-nums">
              {formatCurrency(metrics.totalExposure, bookCurrency)}
            </span>
            <span className="text-xs text-[var(--muted)] font-mono">
              {t('deepSearchBar.found', { count: metrics.count })}
            </span>
          </div>
        )}

        <button aria-label={t('deepSearchBar.searchOperatorGuide')}
          type="button"
          onClick={() => setShowHelper(!showHelper)}
          title={t('deepSearchBar.searchOperatorGuide')}
          className={cn(
            "p-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer shrink-0 border",
            showHelper 
              ? "bg-[var(--brass)]/20 border-[var(--brass)] text-[var(--brass-text)]"
              : "bg-[var(--bg)] border-[var(--line)] text-[var(--muted)] hover:text-[var(--text)]"
          )}
        >
          <HelpCircle aria-hidden="true" size={14} />
        </button>
      </div>

      {showHelper && (
        <div className="absolute left-0 right-0 top-full mt-2 z-40 p-4 bg-[var(--surface-card)] border border-[var(--brass)]/50 rounded-2xl shadow-xl space-y-3 animate-in fade-in duration-150 text-[var(--text)]">
          <div className="flex items-center justify-between border-b border-[var(--line)] pb-2">
            <span className="text-xs font-bold text-[var(--brass-text)] flex items-center gap-1.5">
              <Sparkles aria-hidden="true" size={14} />
              <span>{t('deepSearchBar.deepSearchOperators')}</span>
            </span>
            <button 
              onClick={() => setShowHelper(false)}
              className="text-xs text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
            >
              {t('deepSearchBar.close')}
            </button>
          </div>

          <p className="text-xs text-[var(--muted)]">
            {t('deepSearchBar.clickAnyOperatorChipBelow')}
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2">
            {SEARCH_OPERATORS.map((op) => {
              const OpIcon = op.icon;
              return (
                <button
                  key={op.prefix}
                  onClick={() => handleAppendOperator(op.prefix)}
                  className="flex items-center gap-2 p-2 text-left bg-[var(--surface-elevated)] border border-[var(--line)] hover:border-[var(--brass)] rounded-xl transition-all cursor-pointer group"
                >
                  <div className="p-1.5 bg-[var(--brass)]/10 text-[var(--brass-text)] rounded-lg group-hover:bg-[var(--brass)] group-hover:text-[var(--on-brass)] transition-colors">
                    <OpIcon size={13} />
                  </div>
                  <div>
                    <div className="text-xs font-mono font-bold text-[var(--text)]">{op.prefix}</div>
                    <div className="text-xs text-[var(--muted)] truncate max-w-[160px]">{op.description}</div>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="pt-2 border-t border-[var(--line)] flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{t('deepSearchBar.presets')}</span>
            
            <button
              onClick={() => onChange('> 5000 this month')}
              className="text-xs px-2.5 py-1 bg-[var(--bg)] border border-[var(--line)] hover:border-[var(--brass)] rounded-lg font-mono text-[var(--text-secondary)] cursor-pointer"
            >
              &gt; 5000 this month
            </button>

            <button
              onClick={() => onChange('top 10%')}
              className="text-xs px-2.5 py-1 bg-[var(--bg)] border border-[var(--line)] hover:border-[var(--brass)] rounded-lg font-mono text-[var(--text-secondary)] cursor-pointer"
            >
              top 10%
            </button>

            <button
              onClick={() => onChange('error')}
              className="text-xs px-2.5 py-1 bg-[var(--bg)] border border-[var(--line)] hover:border-[var(--brass)] rounded-lg font-mono text-[var(--text-secondary)] cursor-pointer text-[var(--neg)] hover:text-[var(--neg)]"
            >
              error
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
