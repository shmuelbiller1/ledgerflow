import { runCommand } from '../../../lib/runCommand';
import React, { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { describeError } from '../../../lib/errorRemedies';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { RETENTION_LIMITS, retentionFor, type RetentionSettings } from '../../../lib/retentionPolicy';
import { clearDirtyTracking, registerUnsavedWorkGuard } from '../../../lib/pwaUpdateManager';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';

/**
 * Settings → Security → Data retention (L-08, BJ-05): how long the email log and browser error
 * reports are kept, how long a deleted workspace can be recovered, and legal hold. Owners change
 * it (PUT /api/v1/workspaces/:id/retention); everyone else sees it. The books and the audit
 * trail are always kept while the workspace exists.
 */
/** The retention shape the workspace holds; the route answers the saved copy back. */
type PermissionRetention = ReturnType<typeof retentionFor>;

export default function RetentionSettingsPanel() {
  const t = useArea(settingsAccessWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const user = useAuthStore(s => s.user);
  const isOwner = useCurrentRole() === 'owner';
  const saved = retentionFor(workspace);
  const [form, setForm] = useState<RetentionSettings>(saved);
  const [busy, setBusy] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const dirty = Boolean(workspace) && (Object.keys(saved) as Array<keyof RetentionSettings>).some(k => saved[k] !== form[k]);
  useEffect(() => (dirty ? registerUnsavedWorkGuard(() => true) : undefined), [dirty]);
  if (!workspace) return null;
  const number = (key: 'deletionGraceDays' | 'emailLogDays' | 'errorLogDays') => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm({ ...form, [key]: Math.round(Number(e.target.value) || 0) });

  const save = async () => {
    if (busy || !user) return;
    // Putting a hold on protects data and nothing is destroyed; ask only before lifting it.
    if (saved.legalHold && !form.legalHold && !window.confirm(t('retentionSettingsPanel.liftLegalHoldLogsPast'))) return;
    setBusy(true);
    try {
      const body = await runCommand<{ details?: string; message?: string; retention?: PermissionRetention }>({
        path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/retention`,
        method: 'PUT',
        body: form,
      });
      const store = useAuthStore.getState();
      store.setWorkspaces(store.workspaces.map(w => w.id === workspace.id ? { ...w, retention: body.retention } : w));
      clearDirtyTracking(panelRef.current);
      toast.success(t('retentionSettingsPanel.retentionSettingsSaved'));
    } catch (err) {
      const described = describeError(err, 'update', uiLanguageNow());
      toast.error(described.title, { description: described.remedy });
    } finally {
      setBusy(false);
    }
  };

  const field = 'w-28 px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-sm font-mono disabled:opacity-60';
  return (
    <section ref={panelRef} aria-labelledby="retention-title" className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-xl space-y-4">
      <div className="space-y-1">
        <h2 id="retention-title" className="text-base font-black text-[var(--text)] uppercase tracking-tight">{t('retentionSettingsPanel.dataRetention')}</h2>
        <p className="text-xs text-[var(--muted)] max-w-2xl">
          {t('retentionSettingsPanel.booksAuditTrailKeptAs')}
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-1">
          <label htmlFor="ret-grace" className="micro-label">{t('retentionSettingsPanel.recoveryWindowAfterDeletionDays')}</label>
          <input id="ret-grace" type="number" className={['input-field', field].filter(Boolean).join(' ')} disabled={!isOwner}
            min={RETENTION_LIMITS.deletionGraceDays.min} max={RETENTION_LIMITS.deletionGraceDays.max}
            value={form.deletionGraceDays} onChange={number('deletionGraceDays')} />
        </div>
        <div className="space-y-1">
          <label htmlFor="ret-email" className="micro-label">{t('retentionSettingsPanel.emailSendLogDays0')}</label>
          <input id="ret-email" type="number" className={['input-field', field].filter(Boolean).join(' ')} disabled={!isOwner}
            min={0} max={RETENTION_LIMITS.emailLogDays.max}
            value={form.emailLogDays} onChange={number('emailLogDays')} />
        </div>
        <div className="space-y-1">
          <label htmlFor="ret-errors" className="micro-label">{t('retentionSettingsPanel.browserErrorReportsDays')}</label>
          <input id="ret-errors" type="number" className={['input-field', field].filter(Boolean).join(' ')} disabled={!isOwner}
            min={RETENTION_LIMITS.errorLogDays.min} max={RETENTION_LIMITS.errorLogDays.max}
            value={form.errorLogDays} onChange={number('errorLogDays')} />
        </div>
      </div>
      <div className="flex items-start gap-2 text-sm">
        <input id="ret-hold" type="checkbox" className="mt-1" disabled={!isOwner} checked={form.legalHold}
          aria-describedby="ret-hold-help" onChange={e => setForm({ ...form, legalHold: e.target.checked })} />
        <div>
          <label htmlFor="ret-hold" className="font-semibold">{t('retentionSettingsPanel.legalHold')}</label>
          <p id="ret-hold-help" className="text-xs text-[var(--muted)]">{t('retentionSettingsPanel.lawsuitAuditInvestigationNothingPruned')}</p>
        </div>
      </div>
      {isOwner ? (
        <button type="button" onClick={save} disabled={busy || !dirty} aria-busy={busy || undefined} className="btn-primary">
          {busy ? t('aISettings.saving') : t('retentionSettingsPanel.saveRetention')}
        </button>
      ) : (
        <p className="text-xs text-[var(--muted)]">{t('retentionSettingsPanel.onlyOwnerCanChangeThese')}</p>
      )}
    </section>
  );
}
