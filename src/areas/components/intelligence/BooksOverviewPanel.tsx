import React, { useMemo } from 'react';
import { motion } from 'motion/react';
import { Banknote, Calendar, Scale, TrendingUp, type LucideIcon } from 'lucide-react';
import ChartFrame, { type ChartSeries } from '../charts/ChartFrame';
import FinancialSeriesPlot from '../charts/FinancialSeriesPlot';
import { LoadedEntriesOnlyNote } from '../common/LoadedEntriesOnlyNote';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { booksFindings } from '../../lib/booksFindings';
import { booksOverview } from '../../lib/booksOverview';
import { chartColors } from '../../lib/chartPalette';
import { cn, formatCurrency, getLocalDateISO } from '../../lib/utils';
import type { ChartAccount } from '../../types';
import { intelligenceWords } from '../../locales/areas/intelligence';
import { useEntryWho } from '../../areas/reports/ui/useEntryParties';
import { useArea } from '../../locales/useArea';
import { D3LedgerVisualizer } from './D3LedgerVisualizer';

interface Card { title: string; icon: LucideIcon; figure: string; line: string; bad?: boolean }

/** The first page of the advanced overview: profit, cash, entries that do not add up, and what stands out — every figure counted from the entries. */
export default function BooksOverviewPanel({ accounts, days }: { accounts: ChartAccount[]; days: number }) {
  const t = useArea(intelligenceWords);
  const currency = useBookCurrency();
  const transactions = useLedgerStore(s => s.transactions);
  const projects = useLedgerStore(s => s.projects);
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const whoOf = useEntryWho(transactions);
  const today = getLocalDateISO();
  const money = (cents: number) => formatCurrency(cents, currency);

  const overview = useMemo(() => booksOverview({ transactions, accounts, currency, today, days }), [transactions, accounts, currency, today, days]);
  // `t` is a dependency because the sentences come out in the screen's language
  const findings = useMemo(() => { void t; return booksFindings({ transactions, accounts, projects, nodes, whoOf, currency, today }); }, [t, transactions, accounts, projects, nodes, whoOf, currency, today]);

  const cards: Card[] = [
    {
      title: t('booksOverview.profit', { days }), icon: TrendingUp, figure: money(overview.profitCents), bad: overview.profitCents < 0,
      line: overview.marginPercent === null ? t('booksOverview.noIncome') : t('booksOverview.margin', { percent: overview.marginPercent }),
    },
    { title: t('booksOverview.costs', { days }), icon: Banknote, figure: money(overview.costsCents), line: t('booksOverview.againstIncome', { amount: money(overview.incomeCents) }) },
    {
      title: t('booksOverview.cash'), icon: Calendar, figure: money(overview.cashCents), bad: overview.cashCents < 0 || (overview.cashMonths !== null && overview.cashMonths < 6),
      line: overview.cashMonths !== null
        ? t('booksOverview.cashLasts', { days, months: overview.cashMonths.toFixed(1), loss: money(overview.monthlyLossCents) })
        : overview.monthlyLossCents > 0 ? t('booksOverview.lossWithoutCash', { loss: money(overview.monthlyLossCents) }) 
          : overview.incomeCents === 0 && overview.costsCents === 0 ? t('booksOverview.nothingInDays') : t('booksOverview.incomeCoversCosts'),
    },
    {
      title: t('booksOverview.unbalanced'), icon: Scale, figure: String(overview.unbalanced), bad: overview.unbalanced > 0,
      line: t('booksOverview.entriesChecked', { count: overview.entries }),
    },
  ];
  const series: ChartSeries[] = [
    { key: 'income', name: t('booksOverview.income'), color: chartColors.revenue },
    { key: 'costs', name: t('booksOverview.costsSeries'), color: chartColors.expense },
  ];

  return (
    <motion.div key="radar" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} className="space-y-5">
      <LoadedEntriesOnlyNote testId="books-overview-loaded-only" what={t('booksOverview.theseFigures')} />
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {cards.map(card => (
          <section key={card.title} aria-label={card.title} className="p-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl space-y-2">
            <div className="flex items-start justify-between gap-2 text-[var(--muted)]">
              <h2 className="text-sm font-semibold">{card.title}</h2>
              <card.icon aria-hidden="true" size={16} className="shrink-0" />
            </div>
            <p className={cn('text-xl font-bold tabular-nums', card.bad ? 'text-[var(--neg)]' : 'text-[var(--text)]')}><bdi>{card.figure}</bdi></p>
            <p className="text-sm text-[var(--muted)]">{card.line}</p>
          </section>
        ))}
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        <div className="xl:col-span-7 min-w-0">
          <ChartFrame chartId="books-overview-months" title={t('booksOverview.monthsTitle')} rows={overview.months} currency={currency} series={series}>
            {controls => <FinancialSeriesPlot {...controls} series={series} currency={currency} />}
          </ChartFrame>
        </div>
        <section aria-label={t('booksOverview.standsOut')} className="xl:col-span-5 bg-[var(--surface)] border border-[var(--line)] rounded-xl p-5 space-y-3">
          <h2 className="font-semibold text-[var(--text)]">{t('booksOverview.standsOut')}</h2>
          {findings.length === 0
            ? <p className="text-sm text-[var(--muted)]">{t('booksOverview.nothingStandsOut')}</p>
            : <ul className="space-y-2">{findings.map(line => <li key={line} className="text-sm text-[var(--text)] border-s-2 border-[var(--brass-line)] ps-3">{line}</li>)}</ul>}
        </section>
      </div>

      <D3LedgerVisualizer data={transactions} />
    </motion.div>
  );
}
