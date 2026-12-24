import { runCommand } from '../../lib/runCommand';
import React, { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { formatDate } from '../../lib/utils';
import { describeError } from '../../lib/errorRemedies';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

/**
 * A deleted workspace waits its recovery window (30 days by default; Settings → Security → Data
 * retention) before it is purged (workspacePurgeService.ts). Until then this
 * says when, and an owner can keep it (POST /api/v1/workspaces/:id/cancel-deletion).
 */
export default function PendingDeletionBanner() {
  const t = useArea(layoutWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const user = useAuthStore(s => s.user);
  const role = useCurrentRole();
  const [busy, setBusy] = useState(false);
  if (!workspace || workspace.status !== 'pending_deletion') return null;
  const when = workspace.scheduledPurgeAt ? formatDate(workspace.scheduledPurgeAt.slice(0, 10)) : 'soon';

  const keep = async () => {
    if (!user) return;
    setBusy(true);
    try {
      await runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/cancel-deletion`, method: 'POST' });
      useAuthStore.getState().setWorkspaces(useAuthStore.getState().workspaces.map(w => w.id === workspace.id ? { ...w, status: 'active', scheduledPurgeAt: undefined, deletedAt: undefined } : w));
      toast.success(t('pendingDeletionBanner.kept', { name: workspace.name }));
    } catch (err) {
      const described = describeError(err, 'update', uiLanguageNow());
      toast.error(described.title, { description: described.remedy });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="alert" className="border-b border-[var(--neg)] bg-[var(--neg)]/10 text-[var(--text)] px-4 py-2 text-xs flex flex-wrap items-center gap-3">
      <AlertTriangle size={14} className="text-[var(--neg)]" aria-hidden="true" />
      <span>{fillNodes(t('pendingDeletionBanner.workspaceWasDeletedEverythingWill'), { when: <strong>{when}</strong> })}</span>
      {role === 'owner' ? (
        <button type="button" disabled={busy} onClick={keep} className="underline font-semibold disabled:opacity-50">
          {busy ? t('pendingDeletionBanner.keeping') : t('pendingDeletionBanner.keepWorkspace')}
        </button>
      ) : (
        <span className="text-[var(--muted)]">{t('pendingDeletionBanner.onlyOwnerCanKeep')}</span>
      )}
    </div>
  );
}
