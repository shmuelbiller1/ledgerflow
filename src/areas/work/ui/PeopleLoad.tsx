import { useState } from 'react';
import { toast } from 'sonner';
import ReportSchedule from '../../../components/reporting/ReportSchedule';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { commandErrorMessage, runCommand } from '../../../lib/runCommand';
import { formatDuration, MAX_WEEK_MINUTES, type TimeRates } from '../../../lib/timeEntries';
import { collaborationWords } from '../../../locales/areas/collaboration';
import { useArea } from '../../../locales/useArea';
import type { PersonLoad } from '../domain/capacity';

const shown = (minutes: number) => <bdi dir="ltr">{formatDuration(minutes)}</bdi>;

/** CF-04, on "Time by person and project": the hours each person has, what they logged of them and what is left. */
export default function PeopleLoad({ loads, nameOf, workspaceId, rates, canSet, onSaved }: {
  loads: PersonLoad[]; nameOf: (person: string) => string; workspaceId: string; rates: TimeRates; canSet: boolean; onSaved: (rates: TimeRates) => void;
}) {
  const t = useArea(collaborationWords);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const save = async (person: string) => {
    const text = (typed[person] ?? '').trim().replace(',', '.');
    const forget = () => setTyped(({ [person]: _done, ...rest }) => rest);
    const minutes = Math.round(Number(text) * 60);
    if (typed[person] === undefined || minutes === (rates.weekMinutes?.[person] ?? 0)) { forget(); return; }
    if (!Number.isFinite(minutes) || minutes < 0 || minutes > MAX_WEEK_MINUTES) { toast.error(t('peopleLoad.badHours')); return; }
    const { [person]: _before, ...others } = rates.weekMinutes ?? {};
    const next: TimeRates = { ...rates, weekMinutes: minutes ? { ...others, [person]: minutes } : others };
    try {
      const saved = await runCommand<{ rates?: TimeRates }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/time/rates`, method: 'PUT', body: { rates: next, opened: rates } });
      onSaved(saved.rates ?? next);
      forget();
    } catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); }
  };
  const hoursOf = (person: string) => { const week = rates.weekMinutes?.[person]; return week ? String(Math.round((week / 60) * 100) / 100) : ''; };
  const free = ({ freeMinutes }: PersonLoad) => {
    if (freeMinutes === null) return '—';
    return freeMinutes < 0 ? <span className="font-semibold text-[var(--warn)]">{t('peopleLoad.over', { time: formatDuration(-freeMinutes) })}</span> : shown(freeMinutes);
  };
  return (
    <div className="space-y-1">
      <ReportSchedule caption={t('peopleLoad.title')} rows={loads} rowKey={load => load.person} columns={[
        { header: t('peopleLoad.person'), cell: load => <bdi>{nameOf(load.person)}</bdi> },
        { header: t('peopleLoad.week'), align: 'right', cell: load => (canSet
          ? <input inputMode="decimal" aria-label={t('peopleLoad.weekOf', { name: nameOf(load.person) })} placeholder="—" value={typed[load.person] ?? hoursOf(load.person)}
              onChange={e => setTyped({ ...typed, [load.person]: e.target.value })} onBlur={() => void save(load.person)}
              onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
              className="input-field w-20 rounded border border-[var(--line)] bg-[var(--panel)] px-2 py-1 text-end text-[var(--text)]" />
          : hoursOf(load.person) || '—') },
        { header: t('peopleLoad.capacity'), align: 'right', cell: load => (load.capacityMinutes === null ? '—' : shown(load.capacityMinutes)) },
        { header: t('peopleLoad.logged'), align: 'right', cell: load => shown(load.minutes) },
        { header: t('peopleLoad.billable'), align: 'right', cell: load => shown(load.billableMinutes) },
        { header: t('peopleLoad.free'), align: 'right', cell: free },
        { header: t('peopleLoad.used'), align: 'right', cell: load => (load.used === null ? '—' : `${Math.round(load.used * 100)}%`) },
      ]} />
      <p className="text-xs text-[var(--muted)]">{canSet ? `${t('peopleLoad.explain')} ${t('peopleLoad.howToSet')}` : t('peopleLoad.explain')}</p>
    </div>
  );
}
