import { useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { REPORT_TABS_REGISTRY } from '../../config/registry';
import {
  MAX_REPORT_VIEWS,
  parseReportViews,
  reportViewParams,
  reportViewState,
  reportViewsKey,
  type SavedReportView,
} from '../../lib/reportViews';
import type { ReportUrlState } from '../../lib/reportPermalink';
import { useReportText, fill } from './useReportText';
import ExpandableSection from '../ui/ExpandableSection';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { sendOnEnter } from '../../lib/sendOnEnter';

interface Props {
  state: ReportUrlState;
  onUse: (state: ReportUrlState) => void;
}

/** Named report filters, scoped to this user and workspace on this device. Presentation only. */
export default function ReportViewsControls({ state, onUse }: Props) {
  const user = useAuthStore(store => store.user?.uid || 'guest');
  const workspace = useAuthStore(store => store.currentWorkspaceId || 'none');
  const storageKey = reportViewsKey(user, workspace);
  return (
    <ScopedViews
      key={storageKey}
      state={state}
      onUse={onUse}
      storageKey={storageKey}
      user={user}
      workspace={workspace}
    />
  );
}

function ScopedViews({ state, onUse, storageKey, user, workspace }: Props & {
  storageKey: string;
  user: string;
  workspace: string;
}) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const [views, setViews] = useState<SavedReportView[]>(() => {
    try { return parseReportViews(localStorage.getItem(storageKey)); } catch { return []; }
  });
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const stillCurrent = () =>
    (useAuthStore.getState().user?.uid || 'guest') === user &&
    (useAuthStore.getState().currentWorkspaceId || 'none') === workspace;

  // read again for every change: the profile's views may have arrived after this opened (layoutSync.ts)
  const [onlyHere, setOnlyHere] = useState(false);
  const latest = (): SavedReportView[] => {
    try { return onlyHere ? views : parseReportViews(localStorage.getItem(storageKey)); } catch { return views; }
  };

  /** Returns whether the choice is durable; a refused write keeps the caller's draft intact. */
  function persist(next: SavedReportView[]): boolean {
    if (!stillCurrent()) return false;
    setViews(next);
    setError('');
    try {
      localStorage.setItem(storageKey, JSON.stringify({ version: 1, views: next }));
      setOnlyHere(false);
      return true;
    } catch {
      setOnlyHere(true);
      setError(t('reportViewsControls.browserStorageUnavailableNewViews'));
      return false;
    }
  }

  function saveView() {
    if (!stillCurrent()) return;
    const label = name.trim();
    if (!label || label.length > 80) { setError(t('reportViewsControls.enterViewName180')); return; }
    const kept = latest();
    if (kept.some(view => view.name === label)) { setError(t('reportViewsControls.nameAlreadyExistsRemoveOld')); return; }
    if (kept.length >= MAX_REPORT_VIEWS) { setError(t('reportViewsControls.upReportViewsRemoveOne', { maxReportViews: MAX_REPORT_VIEWS })); return; }
    if (!persist([...kept, { name: label, params: reportViewParams(state), createdAt: new Date().toISOString() }])) return;
    setNotice(t('reportViewsControls.saved', { label }));
    setName('');
  }

  function applyView(view: SavedReportView) {
    if (!stillCurrent()) return;
    const next = reportViewState(view.params, state);
    if (!REPORT_TABS_REGISTRY.some(tab => tab.id === next.report)) {
      setError(t('reportViewsControls.namesReportNoLongerRegistered', { name: view.name }));
      return;
    }
    onUse(next);
    setError('');
    setNotice(t('reportViewsControls.using', { name: view.name }));
  }

  return (
    <ExpandableSection
      title={reportText('r.saved-report-views', 'Saved report views')}
      printHide
      className="min-w-0 rounded-lg bg-[var(--surface)] text-sm text-[var(--text)]"
      summaryClassName="font-medium"
    >
      <p className="text-xs">
        {reportText('r.save-the-report-period-comparison-and-date-range', 'Save the report, period, comparison and date range under a name. It is kept for you in this workspace on this device; no report rows or amounts are stored.')}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <label className="min-w-0 text-sm">{reportText('r.view-name', 'View name')}
          <input value={name} onChange={event => setName(event.target.value)} onKeyDown={sendOnEnter(saveView)} maxLength={80}
            className="input-field block min-h-11 max-w-full rounded border px-2" />
        </label>
        <button type="button" onClick={saveView} className="btn-tonal">{reportText('r.save-this-report-view', 'Save this report view')}</button>
      </div>
      {views.length === 0 && <p className="mt-2 text-xs">{reportText('r.no-saved-report-views-yet', 'No saved report views yet.')}</p>}
      <ul>
        {views.map(view => (
          <li key={view.name} className="mt-2 flex flex-wrap items-center gap-2">
            <bdi dir="auto" className="break-words">{view.name}</bdi>
            <button type="button" onClick={() => applyView(view)} aria-label={fill(reportText('r.use-report-view-0', 'Use report view {0}'), { 0: view.name })}
              className="btn-tonal">{reportText('r.use', 'Use')}</button>
            <button type="button" onClick={() => persist(latest().filter(item => item.name !== view.name))}
              aria-label={fill(reportText('r.remove-report-view-0', 'Remove report view {0}'), { 0: view.name })} className="btn-quiet text-[var(--neg)] hover:text-[var(--neg)]">{reportText('r.remove', 'Remove')}</button>
          </li>
        ))}
      </ul>
      {error && <p role="alert" className="text-sm">{error}</p>}
      <p role="status" className="sr-only">{notice}</p>
    </ExpandableSection>
  );
}
