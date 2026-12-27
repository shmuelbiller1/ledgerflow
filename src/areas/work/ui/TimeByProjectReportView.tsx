import { monthTitle } from '../../../lib/monthTitle';
import { isReportTimeEntry } from '../../../lib/reportListRows';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useReportList } from '../../../hooks/useReportList';
import { useCallback, useMemo, useState } from 'react';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { getLocalDateISO } from '../../../lib/utils';
import { downloadCsv } from '../../../lib/csvExport';
import { formatDuration, type TimeRates } from '../domain/timeEntries';
import { collaborationWords } from '../../../locales/areas/collaboration';
import { useArea } from '../../../locales/useArea';
import { stateWord } from '../../../lib/stateWord';
import { personLoads } from '../domain/capacity';
import PeopleLoad from './PeopleLoad';
import { useHandOvers } from '../../../components/collaboration/useHandOvers';
import {
  timeByPersonProject, timeByProjectCsvRows, TIME_BY_PROJECT_CSV_HEADERS,
} from '../domain/timeByPersonProject';
import ReportSchedule from '../../../components/reporting/ReportSchedule';
import { fill, useReportText } from '../../../components/reporting/useReportText';

/**
 * A-179: who logged time on which project this month. Reads the same time entries the Time screen
 * keeps (its own API), grouped per person and project for one month. Every state counts toward
 * the minutes — this shows where time went, approval and billing stay on the Time screen.
 */
export default function TimeByProjectReportView() {
  const reportText = useReportText();
  const t = useArea(collaborationWords);
  const hoursText = (minutes: number) => fill(reportText('r.duration-hours', '{time} h'), { time: formatDuration(minutes) });
  useLedgerCollections('projects');
  const projects = useLedgerStore(state => state.projects);
  const workspace = useAuthStore(state => state.getCurrentWorkspace());
  const uid = useAuthStore(s => s.user?.uid);
  const role = useCurrentRole();
  const ownTimeOnly = role !== 'owner' && role !== 'accountant';
  const workspaceId = workspace?.id || '';
  const [month, setMonth] = useState(getLocalDateISO().slice(0, 7));
  const { rows: entries, body, loading, failed, error, retry } = useReportList(
    workspaceId ? `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/time` : null, 'entries', isReportTimeEntry);
  const { people } = useHandOvers();
  const nameOf = useCallback((person: string) => {
    const known = people.find(p => p.uid === person);
    return known ? known.email || t('handOver.teammate2', { role: stateWord(known.role) }) : person;
  }, [people, t]);
  const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  // listTime returns at most the 5,000 newest entries visible to the reader.
  const capped = !!entries && entries.length >= 5000;
  const report = useMemo(() => timeByPersonProject({
    entries: entries?.filter(e => e.workspaceId === workspaceId && (!ownTimeOnly || (!!uid && e.person === uid))) || [],
    projects: projects.filter(p => !workspaceId || p.workspaceId === workspaceId),
    month, nameOf,
  }), [entries, projects, workspaceId, month, ownTimeOnly, uid, nameOf]);
  // the answer to a change made here is newer than the list read before it
  const [saved, setSaved] = useState<TimeRates | null>(null);
  const rates = useMemo<TimeRates>(() => {
    if (!ownTimeOnly) return saved ?? (body?.rates as TimeRates | undefined) ?? {};
    return uid && typeof body?.myWeekMinutes === 'number' ? { weekMinutes: { [uid]: body.myWeekMinutes } } : {};
  }, [ownTimeOnly, saved, body, uid]);
  const loads = useMemo(() => {
    // who keeps the hours sees everybody, or there would be nowhere to type them
    const everybody = ownTimeOnly ? [] : people.filter(p => !report.people.some(logged => logged.person === p.uid)).map(p => ({ person: p.uid, minutes: 0, billableMinutes: 0 }));
    return personLoads({ logged: [...report.people, ...everybody], weekMinutes: rates.weekMinutes ?? {}, month, today: getLocalDateISO() });
  }, [report.people, people, rates.weekMinutes, ownTimeOnly, month]);

  return <section aria-label={reportText('r.time-by-person-and-project', 'Time by person and project')} className="p-4 space-y-4 min-w-0">
    <h2>{reportText('r.time-by-person-and-project', 'Time by person and project')}</h2>
    <p className="text-sm text-[var(--muted)]">
      {reportText('r.who-logged-time-on-which-project-in-the-chosen-m', 'Who logged time on which project in the chosen month, from the Time screen\'s entries. Every entry counts toward the minutes whatever its state — not submitted, waiting, approved or already invoiced — with the billable part and the part still waiting for approval shown inside it, never added twice. An entry with no project is No project recorded. Approving and billing time stay on the Time screen.')}
    </p>

    <div className="flex flex-wrap items-end gap-3" data-print-hide>
      <label className="flex flex-col gap-1 text-sm">{reportText('r.month', 'Month')}
        <input type="month" aria-label={reportText('r.month', 'Month')} className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
          value={month} onChange={e => setMonth(e.target.value)} />
      </label>
      <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" disabled={capped || !report.rows.length}
        onClick={() => downloadCsv('time-by-person-and-project', [...TIME_BY_PROJECT_CSV_HEADERS], timeByProjectCsvRows(report.rows))}>{reportText('r.export-csv', 'Export CSV')}</button>
    </div>

    {!validMonth && <p role="alert">{reportText('r.choose-a-real-calendar-month', 'Choose a real calendar month.')}</p>}
    {ownTimeOnly && <p className="text-sm text-[var(--muted)]">{reportText('r.time-personal-scope', 'Only your own time entries are included.')}</p>}
    {capped && <p role="alert">{reportText('r.time-capped', 'Only the newest 5,000 visible entries were returned. This month may be incomplete; CSV is unavailable.')}</p>}
    {loading && <p role="status" className="text-sm text-[var(--muted)]">{reportText('r.reading-the-time-entries', 'Reading the time entries…')}</p>}
    {failed && <div className="space-y-2">
      <p role="alert" className="text-sm">{reportText('r.the-time-entries-could-not-be-read', 'The time entries could not be read:')} {error || reportText('r.missing-report-rows', 'The response did not contain report rows.')}</p>
      <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" onClick={retry}>{reportText('r.retry', 'Retry')}</button>
    </div>}

    {entries && validMonth && !capped && loads.length > 0 && <PeopleLoad loads={loads} nameOf={nameOf} workspaceId={workspaceId} rates={rates} canSet={!ownTimeOnly} onSaved={setSaved} />}

    {report.rows.length > 0 && <ReportSchedule columnControls allowDisplayedExport={!capped} rows={report.rows}
      rowKey={row => JSON.stringify([row.person, row.projectId])}
      caption={<>{reportText('r.time-logged-by-person-and-project', 'Time logged by person and project,')} <bdi>{validMonth ? monthTitle(month) : month}</bdi></>}
      columns={[
        { header: reportText('r.person', 'Person'), cell: row => <bdi>{row.personName}</bdi> },
        { header: reportText('r.project', 'Project'), cell: row => <bdi>{row.projectId ? row.projectName : reportText('r.unspecified-project', 'No project recorded')}</bdi> },
        { header: reportText('r.time', 'Time'), align: 'right', cell: row => hoursText(row.minutes) },
        { header: reportText('r.billable-2', 'Billable'), align: 'right', cell: row => hoursText(row.billableMinutes) },
        { header: reportText('r.waiting-for-approval', 'Waiting for approval'), align: 'right', cell: row => row.waitingMinutes ? hoursText(row.waitingMinutes) : '—' },
        { header: reportText('r.entries', 'Entries'), align: 'right', cell: row => row.entries },
      ]} />}
    {entries && validMonth && !capped && !report.rows.length && <p role="status">{reportText('r.no-time-is-logged-in', 'No time is logged in')} <bdi>{monthTitle(month)}</bdi>.</p>}

    <p className="text-xs text-[var(--muted)]">
      {reportText('r.time-logged-for-a-customer-without-a-project-is', 'Time logged for a customer without a project is in No project recorded here; the Time screen keeps the customer on each entry. Minutes are exact in the CSV.')}
    </p>
  </section>;
}
