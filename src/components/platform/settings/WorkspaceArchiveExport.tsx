/**
 * E-21: read-only server-backed archive button on Settings → Backup & Export.
 * No browser-cache fallback: a ZIP cannot be described as complete when the
 * workspace's older rows may not be loaded.
 */
import { useState } from 'react';
import { commonWords } from '../../../locales/areas/common';

import { Archive, Download } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { getLocalDateISO } from '../../../lib/utils';
import { buildWorkspaceArchive } from '../../../lib/workspaceArchive';
import { recordBackupCompleted } from '../../../lib/ledgerBackupHealth';
import { BRAND } from '../../../config/brand';
import { readVerifiedBackup, saveBlob, useServerExport } from '../../../hooks/useServerExport';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';

export default function WorkspaceArchiveExport() {
  const scope = useAuthStore(s => String(s.user?.uid || 'guest') + ':' + String(s.currentWorkspaceId || 'none'));
  return <WorkspaceArchiveExportBody key={scope} />;
}

function WorkspaceArchiveExportBody() {
  const t = useArea(settingsImportWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const uid = useAuthStore(s => s.user?.uid);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const role = useCurrentRole();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reminderFailed, setReminderFailed] = useState(false);
  const allowed = !isGuest && role === 'owner' && Boolean(uid && workspaceId);
  const failure = t('workspaceArchiveExport.serverExportFailedNoIncomplete');

  const { start } = useServerExport({
    allowed, setBusy, setError, failure,
    run: async ({ workspaceId: selectedId, signal, stillHere }) => {
      setReminderFailed(false);
      const source = await readVerifiedBackup(selectedId, signal, failure);
      if (!stillHere()) return;
      const archive = await buildWorkspaceArchive(source, selectedId);
      if (!stillHere()) return;
      saveBlob(archive.blob, `${BRAND.fileSlug}-archive-` + selectedId.replace(/[^a-zA-Z0-9_-]/g, '_') + '-' + getLocalDateISO() + '.zip');
      // The download has already started. A storage error only affects the local reminder.
      try {
        recordBackupCompleted(selectedId);
      } catch {
        setReminderFailed(true);
        return;
      }
      toast.success(t('workspaceArchiveExport.workspaceZipDownloadStartedKeep'));
    },
  });
  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-6">
      <div className="mb-4 flex items-center gap-3">
        <Archive aria-hidden="true" className="text-[var(--brass-text)]" size={24} />
        <h3 className="font-bold text-[var(--text)]">{t('workspaceArchiveExport.workspaceArchiveZip')}</h3>
      </div>
      <p className="mb-3 text-sm text-[var(--muted)]">
        {t('workspaceArchiveExport.oneZipVerifiedServerBackup')}
      </p>
      <p className="mb-5 text-xs text-[var(--muted)]">
        {t('workspaceArchiveExport.archiveListsAttachedFilesNames')}
      </p>
      {error && <p role="alert" className="mb-3 text-xs text-[var(--neg)]">{error}</p>}
      {reminderFailed && <p role="status" className="mb-3 text-sm text-[var(--muted)]">
        {t('workspaceArchiveExport.zipDownloadStartedButReminder')}
      </p>}
      <button type="button" onClick={() => void start()} disabled={!allowed || busy} aria-busy={busy || undefined}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-[var(--brass)] px-4 py-2 text-sm font-semibold text-[var(--on-brass)] hover:bg-[var(--brass-hover)] disabled:opacity-40">
        <Download size={16} aria-hidden="true" />
        {busy ? t('workspaceArchiveExport.preparingVerifiedArchive') : t('workspaceArchiveExport.downloadWorkspaceZipArchive')}
      {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
      {!allowed && <p className="mt-2 text-xs text-[var(--muted)]">{t('iifListExport.workspaceOwnerSignRequired')}</p>}
    </div>
  );
}
