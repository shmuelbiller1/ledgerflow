import { useId, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { reportFilterLabels } from '../../../lib/dimensionUtils';
import { filterOfRows, filterOfText, rowsOfFilter, type LabelFilterRow } from '../../../lib/labelFilterRows';
import { formatLabelExpression, singleLabelExpression } from '../../../lib/labelExpression';
import {
  MAX_PAGE_NAME, MAX_PAGE_PARTS, OWN_PAGE_PERIODS, OWN_PAGE_REPORTS, ownPagePeriod, type OwnPage, type OwnPagePart,
} from '../../../lib/ownPages';
import { validCustomReportPeriod } from '../../../lib/reportCustomPeriod';
import { workspaceToday } from '../../../lib/utils';
import { LabelFilterRows } from '../../common/LabelFilterRows';
import { useLabelFilterTexts } from '../../common/useLabelFilterTexts';
import { useOwnPageWords } from './useOwnPageWords';

const icon = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-[var(--line)] disabled:opacity-40';

type Draft = OwnPagePart & { key: number; rows: LabelFilterRow[] };
const draftOf = (part: OwnPagePart, key: number): Draft => ({ ...part, key, rows: rowsOfFilter(filterOfText(part.labels)) });
const textOfRows = (rows: LabelFilterRow[]) => { const e = singleLabelExpression(filterOfRows(rows)); return e ? formatLabelExpression(e) : ''; };

/** Choose the reports of a page, and for each its dates, comparison and labels. */
export function OwnPageEditor({ page, error, onSave, onCancel }: { page: OwnPage; error: string; onSave: (page: OwnPage) => void; onCancel: () => void }) {
  const { t, reportName, periodName } = useOwnPageWords();
  const id = useId();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const nodes = useLedgerStore(s => s.dimensionNodes) || [];
  const texts = useLabelFilterTexts();
  const labels = reportFilterLabels(workspace?.dimensions);
  const [name, setName] = useState(page.name);
  const [parts, setParts] = useState<Draft[]>(() => page.parts.map((part, i) => draftOf(part, i)));
  const set = (key: number, change: Partial<Draft>) => setParts(list => list.map(p => (p.key === key ? { ...p, ...change } : p)));
  const move = (at: number, by: -1 | 1) => setParts(list => {
    const next = [...list];
    [next[at], next[at + by]] = [next[at + by], next[at]];
    return next;
  });
  const add = () => setParts(list => [...list, draftOf({ report: 'profit-and-loss', period: 'this-month', compare: 'none', labels: '' }, Math.max(-1, ...list.map(p => p.key)) + 1)]);
  const badDates = parts.some(p => typeof p.period !== 'string' && !validCustomReportPeriod(p.period));
  return (
    <form className="space-y-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4" onSubmit={e => {
      e.preventDefault();
      onSave({ name, parts: parts.map(({ key: _key, rows, ...part }) => ({ ...part, labels: OWN_PAGE_REPORTS[part.report].labels ? textOfRows(rows) : '' })) });
    }}>
      <label className="block max-w-md text-sm font-semibold">{t('ownPages.name')}
        <input value={name} onChange={e => setName(e.target.value)} maxLength={MAX_PAGE_NAME} required className="input-field min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-sm text-[var(--text)]" />
      </label>
      <ol className="space-y-3">
        {parts.map((part, i) => {
          const can = OWN_PAGE_REPORTS[part.report];
          const own = typeof part.period !== 'string';
          return (
            <li key={part.key} aria-label={t('ownPages.reportNumber', { number: i + 1 })} className="grid gap-3 rounded-lg border border-[var(--line)] p-3 sm:grid-cols-2 lg:grid-cols-4">
              <label className="block text-xs font-bold" htmlFor={`${id}-${part.key}-r`}>{t('ownPages.report')}
                <select id={`${id}-${part.key}-r`} className="input-field min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-sm text-[var(--text)]" value={part.report} onChange={e => set(part.key, { report: e.target.value, ...(OWN_PAGE_REPORTS[e.target.value].compare ? {} : { compare: 'none' as const }) })}>
                  {Object.keys(OWN_PAGE_REPORTS).map(r => <option key={r} value={r}>{reportName(r)}</option>)}
                </select>
              </label>
              <div>
                <label className="block text-xs font-bold" htmlFor={`${id}-${part.key}-p`}>{can.dates === 'as-of' ? t('ownPages.atTheEndOf') : t('ownPages.period')}</label>
                <select id={`${id}-${part.key}-p`} className="input-field min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-sm text-[var(--text)]" value={own ? 'own' : part.period as string}
                  onChange={e => set(part.key, { period: OWN_PAGE_PERIODS.find(p => p === e.target.value) ?? ownPagePeriod(part.period, workspaceToday(), workspace?.fiscalYearStartMonth || 1) })}>
                  {OWN_PAGE_PERIODS.map(p => <option key={p} value={p}>{periodName(p)}</option>)}
                  <option value="own">{t('ownPages.ownDates')}</option>
                </select>
                {typeof part.period !== 'string' && <div className="flex gap-2">
                  {(['startDate', 'endDate'] as const).map(side => (
                    <input key={side} type="date" aria-label={side === 'startDate' ? t('ownPages.from') : t('ownPages.to')} className="input-field min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-sm text-[var(--text)]"
                      value={(part.period as { startDate: string; endDate: string })[side]}
                      onChange={e => set(part.key, { period: { ...(part.period as { startDate: string; endDate: string }), [side]: e.target.value } })} />
                  ))}
                </div>}
              </div>
              {can.compare ? <label className="block text-xs font-bold" htmlFor={`${id}-${part.key}-c`}>{t('ownPages.compareWith')}
                <select id={`${id}-${part.key}-c`} className="input-field min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-sm text-[var(--text)]" value={part.compare} onChange={e => set(part.key, { compare: e.target.value as OwnPagePart['compare'] })}>
                  <option value="none">{t('ownPages.nothing')}</option>
                  <option value="previous">{t('ownPages.periodBefore')}</option>
                  <option value="lastYear">{t('ownPages.yearBefore')}</option>
                </select>
              </label> : <span aria-hidden="true" className="hidden lg:block" />}
              {can.labels ? <LabelFilterRows rows={part.rows} onChange={rows => set(part.key, { rows })} labels={labels} nodes={nodes} several texts={texts} /> : <span aria-hidden="true" className="hidden lg:block" />}
              <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
                <button type="button" className={icon} disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('ownPages.moveUp', { number: i + 1 })}><ArrowUp aria-hidden="true" size={16} /></button>
                <button type="button" className={icon} disabled={i === parts.length - 1} onClick={() => move(i, 1)} aria-label={t('ownPages.moveDown', { number: i + 1 })}><ArrowDown aria-hidden="true" size={16} /></button>
                <button type="button" className={icon} disabled={parts.length === 1} onClick={() => setParts(list => list.filter(p => p.key !== part.key))} aria-label={t('ownPages.takeOff', { number: i + 1 })}><X aria-hidden="true" size={16} /></button>
              </div>
            </li>
          );
        })}
      </ol>
      {parts.length < MAX_PAGE_PARTS && <button type="button" onClick={add} className="btn-tonal inline-flex min-h-11 items-center gap-1 px-3 text-sm"><Plus aria-hidden="true" size={16} />{t('ownPages.addReport')}</button>}
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
      {badDates && <p role="alert" className="text-sm text-[var(--neg)]">{t('ownPages.datesWrong')}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={badDates} className="btn-primary min-h-11 px-4 text-sm">{t('ownPages.save')}</button>
        <button type="button" onClick={onCancel} className="btn-tonal min-h-11 px-4 text-sm">{t('ownPages.cancel')}</button>
      </div>
    </form>
  );
}
