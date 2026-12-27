import React from 'react';
import { ChevronRight } from 'lucide-react';
import { cn, formatCurrency } from '../../lib/utils';
import { percentWidthStyle, percentOf } from '../../lib/percentBar';
import { transactionsWords } from '../../locales/areas/transactions';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';

interface PivotViewProps {
  pivotData: Array<{ id: string, name: string, value: number, count: number }>;
  formatCurrency: (cents: number, currency: string) => string;
}

export default function PivotView({ pivotData }: PivotViewProps) {
  const t = useArea(transactionsWords);
  const bookCurrency = useBookCurrency();
  /** the busiest account fills its bar, the others are measured by it */
  const most = Math.max(1, ...pivotData.map(item => Math.abs(item.value)));
  return (
    <div className="p-4 md:p-8 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
      {pivotData.map((item) => (
        <div key={item.id} className="bg-[var(--surface)] border border-[var(--line)] rounded-xl p-6 shadow-sm hover:shadow-md transition-all group">
          <div className="flex items-center justify-between mb-6">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-[var(--ink)] rounded-xl flex items-center justify-center text-[var(--faint)] group-hover:bg-[var(--warn-soft)] group-hover:text-[var(--warn)] transition-colors">
                <ChevronRight size={20} />
              </div>
              <h2 className="font-bold text-[var(--text)]">{item.name}</h2>
            </div>
            <span className="text-xs font-bold text-[var(--faint)] uppercase tracking-widest">{t('pivotView.txns', { count: item.count })}</span>
          </div>
          
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs text-[var(--muted)]">{t('pivotView.totalVolume')}</span>
              <span className={cn(
                "font-mono font-bold tabular-nums",
                item.value >= 0 ? "text-[var(--pos)]" : "text-[var(--neg)]"
              )}>
                {formatCurrency(item.value, bookCurrency)}
              </span>
            </div>
            <div className="w-full bg-[var(--surface)] h-1.5 rounded-full overflow-hidden">
              <div 
                className="bg-[var(--warn)] h-full rounded-full" 
                style={percentWidthStyle(percentOf(Math.abs(item.value), most))}
              />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
