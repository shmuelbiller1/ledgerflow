import React, { useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { saveWorkspaceSettings } from '../../lib/workspaceSettingsSave';
import { workspaceScope } from '../../lib/serverAction';
import { REPORT_NOTE_MAX, reportNoteKey, withReportNote } from '../../lib/reportNotes';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

/**
 * R-4: the note for this report and period, above the report and in its print / PDF. Owners and accountants write it
 * (it is a workspace setting); everyone who can see the report reads it.
 */
export default function ReportNote({ report, startDate, endDate }: { report: string; startDate: string; endDate: string }) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const role = useCurrentRole();
  // workspace settings are written by owners and accountants (the database's admin_update policy)
  const canWrite = role === 'owner' || role === 'accountant';
  const key = reportNoteKey(report, startDate, endDate);
  const saved = workspace?.reportNotes?.[key] || '';
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(saved);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!workspace?.id) return;
    const workspaceId = workspace.id;
    const next = withReportNote(workspace.reportNotes, key, text);
    if ('problem' in next) { toast.error(next.problem); return; }
    // a save that finishes after the user moved to another workspace or account changes nothing on screen
    const scope = workspaceScope(() => useAuthStore.getState().currentWorkspaceId);
    setBusy(true);
    try {
      // only this note's field is written, so a note someone else saved meanwhile for another report or period stays
      const value = text.trim();
      await saveWorkspaceSettings(workspaceId, { reportNotes: { [key]: value || null } });
      if (!scope.isCurrent()) return;
      const { workspaces: current, setWorkspaces } = useAuthStore.getState();
      setWorkspaces(current.map(w => {
        if (w.id !== workspaceId) return w;
        const notes = { ...(w.reportNotes || {}) };
        if (value) notes[key] = value; else delete notes[key];
        return { ...w, reportNotes: notes };
      }));
      setEditing(false);
      toast.success(text.trim() ? t('reportNote.noteSaved') : t('reportNote.noteRemoved'));
    } catch {
      if (scope.isCurrent()) toast.error(t('reportNote.couldNotSaveNote'));
    } finally {
      if (scope.isCurrent()) setBusy(false);
    }
  };

  if (!saved && !canWrite) return null;
  return (
    <section aria-label={reportText('r.report-note', 'Report note')} data-testid="report-note" className="rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3 text-sm">
      {editing ? (
        <div className="space-y-2" data-print-hide>
          <label className="flex flex-col gap-1">
            <span className="text-xs text-[var(--muted)]">{reportText('r.note-for-this-report-and-period', 'Note for this report and period')}</span>
            <textarea value={text} maxLength={REPORT_NOTE_MAX} onChange={e => setText(e.target.value)} rows={2} className="input-field w-full rounded border border-[var(--line)] bg-[var(--panel)] p-2 text-[var(--text)]" placeholder={reportText('r.e-g-rent-was-paid-late-this-month', 'e.g. Rent was paid late this month')} />
          </label>
          <div className="flex gap-2">
            <button type="button" disabled={busy} aria-busy={busy} onClick={() => void save()} className="min-h-11 px-3 rounded bg-[var(--brass)] text-[var(--on-brass)] font-semibold disabled:opacity-50">{busy ? reportText('r.saving', 'Saving…') : reportText('r.save-note', 'Save note')}</button>
            <button type="button" disabled={busy} aria-busy={busy} onClick={() => { setText(saved); setEditing(false); }} className="min-h-11 px-3 rounded border border-[var(--line)]">{reportText('r.cancel', 'Cancel')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
          </div>
        </div>
      ) : saved ? (
        <div className="flex flex-wrap items-start gap-2">
          <p className="flex-1 whitespace-pre-wrap"><span className="font-semibold">{reportText('r.note-2', 'Note:')} </span><bdi>{saved}</bdi></p>
          {canWrite && <button type="button" data-print-hide onClick={() => { setText(saved); setEditing(true); }} className="min-h-11 px-2 text-xs underline">{reportText('r.edit-note', 'Edit note')}</button>}
        </div>
      ) : (
        <button type="button" data-print-hide onClick={() => { setText(''); setEditing(true); }} className="min-h-11 text-xs underline text-[var(--muted)]">{reportText('r.add-a-note-for-this-period', 'Add a note for this period')}</button>
      )}
    </section>
  );
}
