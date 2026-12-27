import { useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { saveWorkspaceSettings } from '../../lib/workspaceSettingsSave';
import { EMAILABLE_REPORTS, addMondayEmail, mondayScheduleFor } from '../../lib/emailMeMondays';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

/** EU-F3: one click to get this report every Monday (owners and accountants keep schedules; others see nothing). */
export default function EmailMeMondays({ reportTab }: { reportTab: string }) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const email = useAuthStore(s => s.user?.email) || '';
  const role = useCurrentRole();
  const [busy, setBusy] = useState(false);
  const kind = EMAILABLE_REPORTS[reportTab];
  if (!kind || !workspace?.id || !email || (role !== 'owner' && role !== 'accountant')) return null;
  const schedules = workspace.scheduledReports || [];
  if (mondayScheduleFor(schedules, kind, email)) {
    return <span className="text-xs text-[var(--muted)]" data-testid="email-me-mondays">{reportText('r.emailed-to-you-every-monday', 'Emailed to you every Monday')}</span>;
  }
  const add = async () => {
    if (busy) return;
    const result = addMondayEmail(schedules, kind, email, `sr_${globalThis.crypto.randomUUID().slice(0, 12)}`);
    if ('problem' in result) { toast.error(result.problem); return; }
    setBusy(true);
    const uid = useAuthStore.getState().user?.uid;
    // a reply after a sign-out or another account changes nothing here; the list it updates is the one now kept
    const stillSame = () => useAuthStore.getState().user?.uid === uid;
    try {
      await saveWorkspaceSettings(workspace.id, { scheduledReports: result.next });
      if (!stillSame()) return;
      const latest = useAuthStore.getState().workspaces;
      useAuthStore.getState().setWorkspaces(latest.map(w => (w.id === workspace.id ? { ...w, scheduledReports: result.next } : w)));
      toast.success(t('emailMeMondays.youllGetEveryMondayWeek'));
    } catch {
      if (stillSame()) toast.error(t('emailMeMondays.couldNotSaveScheduleOwners'));
    } finally { setBusy(false); }
  };
  return (
    <button type="button" data-testid="email-me-mondays" disabled={busy} aria-busy={busy} onClick={() => void add()}
      className="min-h-11 px-3 border border-[var(--line)] rounded-md text-xs disabled:opacity-50">{busy ? reportText('emailMeMondays.saving', 'Saving…') : reportText('r.email-me-this-every-monday', 'Email me this every Monday')}</button>
  );
}
