import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CashForecastLine, CashForecastReport } from '../../../lib/cashForecast13Week';
import { RowTable } from '../../../components/ui/RowTable';
import { addMonthsYMD } from '../../../lib/calendarDate';
import { monthTitle, screenLocale } from '../../../lib/monthTitle';
import { formatCurrency, formatDate } from '../../../lib/utils';
import { reportingWords } from '../../../locales/areas/reporting';
import { useArea } from '../../../locales/useArea';
import { useUIStore } from '../../../stores/useUIStore';
import { firstShortDay, moneyDays, monthRows, type MoneyDay } from '../domain/moneyCalendar';

/** The day the reader's own calendars start on: Sunday in New York, Monday in Paris. */
function firstWeekday(): number {
  const locale = new Intl.Locale(screenLocale()) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
  return (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay === 1 ? 1 : 0;
}
/** 4 January 2026 is a Sunday. */
const weekdayName = (weekday: number) => new Date(2026, 0, 4 + weekday).toLocaleDateString(screenLocale(), { weekday: 'short' });

/** EASE P-22: the same forecast as a month: what comes in and goes out each day, and what is left after it. */
export function MoneyCalendar({ report, currency }: { report: CashForecastReport; currency: string }) {
  const t = useArea(reportingWords);
  const openRecord = useUIStore(state => state.openRecord);
  const days = useMemo(() => moneyDays(report), [report]);
  const byDate = useMemo(() => new Map(days.map(day => [day.date, day])), [days]);
  const firstMonth = days[0]?.date.slice(0, 7) ?? '';
  const lastMonth = days[days.length - 1]?.date.slice(0, 7) ?? '';
  const [wanted, setWanted] = useState(firstMonth);
  const [picked, setPicked] = useState('');
  if (!firstMonth) return null;
  const month = wanted < firstMonth || wanted > lastMonth ? firstMonth : wanted;
  const start = firstWeekday();
  const move = (by: number) => { setWanted(addMonthsYMD(`${month}-01`, by).slice(0, 7)); setPicked(''); };
  const money = (cents: number) => formatCurrency(cents, currency);
  const amounts = (day: MoneyDay) => <>
    {day.inCents > 0 && <span className="block text-[var(--pos)]">+{money(day.inCents)}</span>}
    {day.outCents > 0 && <span className="block text-[var(--text)]">−{money(day.outCents)}</span>}
  </>;
  const left = (day: MoneyDay) => <span className={`block ${day.closingCents < 0 ? 'text-[var(--neg)] font-semibold' : 'text-[var(--muted)]'}`}>{t('moneyCalendar.left', { amount: money(day.closingCents) })}</span>;
  const short = firstShortDay(days);
  const shown = byDate.get(picked);
  const busy = days.filter(day => day.date.startsWith(month) && day.lines.length > 0);
  const name = (line: CashForecastLine) => {
    const kind = line.kind === 'recurring' ? null : line.kind;
    return kind
      ? <button type="button" onClick={() => openRecord({ type: kind, id: line.recordId })} className="min-h-11 text-start text-[var(--brass-text)] hover:underline"><bdi>{line.label}</bdi></button>
      : <bdi>{line.label}</bdi>;
  };
  const dayCell = (date: string | null) => {
    const day = byDate.get(date ?? '');
    const number = date ? String(Number(date.slice(8))) : '';
    return day && day.lines.length > 0
      ? <button type="button" aria-pressed={picked === date} onClick={() => setPicked(picked === date ? '' : day.date)} className="option-state w-full h-full p-2 text-start align-top hover:bg-[var(--elevated)]"><span className="block font-semibold">{number}</span>{amounts(day)}{left(day)}</button>
      : <div className="p-2">{number}</div>;
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2" data-print-hide>
        <button type="button" onClick={() => move(-1)} disabled={month <= firstMonth} aria-label={t('moneyCalendar.earlier')} className="btn-icon"><ChevronLeft aria-hidden="true" className="w-4 h-4 rtl:rotate-180" /></button>
        <h3 className="font-semibold text-[var(--text)] min-w-40 text-center" aria-live="polite">{monthTitle(month)}</h3>
        <button type="button" onClick={() => move(1)} disabled={month >= lastMonth} aria-label={t('moneyCalendar.later')} className="btn-icon"><ChevronRight aria-hidden="true" className="w-4 h-4 rtl:rotate-180" /></button>
      </div>
      <p className={`text-sm ${short ? 'text-[var(--neg)] font-semibold' : 'text-[var(--muted)]'}`}>
        {short ? t('moneyCalendar.short', { day: formatDate(short.date), amount: money(short.closingCents) }) : t('moneyCalendar.enough')}
      </p>
      <div className="hidden md:block">
        <RowTable
          caption={t('moneyCalendar.caption', { month: monthTitle(month) })}
          captionClassName="sr-only"
          rowHeaderColumn={false}
          tableClassName="w-full table-fixed border-collapse text-xs"
          rows={monthRows(month, start)}
          rowKey={row => row.find(Boolean) ?? month}
          columns={Array.from({ length: 7 }, (_, column) => ({
            header: weekdayName((start + column) % 7),
            headClassName: 'p-2 text-start font-medium text-[var(--muted)]',
            cellProps: (row: Array<string | null>) => ({ className: `h-20 align-top border border-[var(--line)] p-0 tabular-nums font-normal text-start ${byDate.has(row[column] ?? '') ? 'bg-[var(--surface)]' : 'bg-[var(--panel)] text-[var(--muted)]'}` }),
            cell: (row: Array<string | null>) => dayCell(row[column]),
          }))}
        />
      </div>
      <ul className="md:hidden divide-y divide-[var(--line)] text-sm tabular-nums">
        {busy.map(day => (
          <li key={day.date}>
            <button type="button" aria-pressed={picked === day.date} onClick={() => setPicked(picked === day.date ? '' : day.date)} className="option-state w-full min-h-11 py-2 px-2 flex justify-between gap-3 text-start">
              <span>{formatDate(day.date)}</span><span className="text-end">{amounts(day)}{left(day)}</span>
            </button>
          </li>
        ))}
        {busy.length === 0 && <li className="py-2 text-[var(--muted)]">{t('moneyCalendar.quiet')}</li>}
      </ul>
      {shown && (
        <section aria-label={formatDate(shown.date)} className="rounded-xl border border-[var(--line)] p-4 space-y-1 text-sm">
          <h4 className="font-semibold text-[var(--text)]">{formatDate(shown.date)}</h4>
          <ul>
            {shown.lines.map(line => (
              <li key={`${line.kind}-${line.id}`} className="flex items-center justify-between gap-3">
                <span>{name(line)}{line.overdue ? ` ${t('moneyCalendar.late', { day: formatDate(line.date) })}` : ''}</span>
                <span className="tabular-nums whitespace-nowrap">{line.direction === 'inflow' ? '+' : '−'}{money(line.cents)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
