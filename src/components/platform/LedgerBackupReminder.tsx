import React, { useEffect } from 'react';
import { ShieldAlert, Download, X } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { getBackupHealth, BackupHealth } from '../../lib/ledgerBackupHealth';
import { usePageSyncedState } from '../../hooks/usePageSyncedState';
import { settingsWords } from '../../locales/areas/settings';
import { useArea } from '../../locales/useArea';

export const LedgerBackupReminder: React.FC = () => {
  const t = useArea(settingsWords);
  const currentWorkspaceId = useAuthStore(s => s.currentWorkspaceId);
  const isGuest = useAuthStore(s => s.isGuest);
  const userId = useAuthStore(s => s.user?.uid);
  const setActiveTab = useUIStore(s => s.setActiveTab);
  const identityKey = JSON.stringify([currentWorkspaceId, isGuest, userId]);
  const [health, setHealth] = usePageSyncedState<BackupHealth>(identityKey, getBackupHealth(currentWorkspaceId), () => getBackupHealth(currentWorkspaceId));
  const [isDismissed, setIsDismissed] = usePageSyncedState(identityKey, false, false);

  useEffect(() => {
    const handleBackupDone = () => {
      setHealth(getBackupHealth(currentWorkspaceId));
    };

    window.addEventListener('ledgerflow:backup_completed', handleBackupDone);
    return () => window.removeEventListener('ledgerflow:backup_completed', handleBackupDone);
  }, [currentWorkspaceId, setHealth]);

  const showBackup = !isGuest && health.isDue && !isDismissed;
  if (!userId && isGuest) return (
    <div role="status" aria-label={t('ledgerBackupReminder.sampleCompany')} className="flex min-h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--brass-line)] bg-[var(--brass-soft)] px-3 py-1.5 text-xs text-[var(--text)]">
      <span className="min-w-0">{t('ledgerBackupReminder.sampleCompanySignUpKeep')}</span>
      <button type="button" onClick={() => useAuthStore.getState().setIsGuest(false)} className="btn-tonal min-h-11 shrink-0 px-3 text-xs">{t('ledgerBackupReminder.signUp')}</button>
    </div>
  );
  if (!showBackup) {
    return null;
  }

  const handleGoToBackup = () => {
    setActiveTab('settings' as unknown as string);
  };

  return (<>
    <div role="status" aria-label={t('ledgerBackupReminder.ledgerNotices')} data-testid="compact-ledger-notices"
      className="sm:hidden flex min-h-11 shrink-0 items-center gap-2 border-b border-[var(--line)] bg-[var(--surface)] text-[var(--text)] px-3 text-xs font-medium">
      <span className="min-w-0 flex-1 truncate">
        {t('ledgerBackupReminder.backupDue')}
      </span>
      {showBackup && <button onClick={handleGoToBackup} aria-label={t('ledgerBackupReminder.exportBackup')} title={t('ledgerBackupReminder.exportBackup')}
        className="min-h-11 min-w-11 inline-flex items-center justify-center rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus)]">
        <Download aria-hidden="true" className="w-4 h-4" />
      </button>}
      <button onClick={() => setIsDismissed(true)} aria-label={t('ledgerBackupReminder.dismissNotices')} title={t('ledgerBackupReminder.dismissNotices')}
        className="min-h-11 min-w-11 inline-flex items-center justify-center rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus)]">
        <X aria-hidden="true" className="w-4 h-4" />
      </button>
    </div>
    {showBackup &&
    <div 
      role="status"
      id="ledger-backup-reminder-banner"
      className="hidden sm:flex bg-[var(--warn)]/10 border-b border-[var(--warn-line)]/20 text-[var(--warn)] dark:text-[var(--warn)] px-4 py-1 min-h-9 items-center justify-between text-xs font-medium transition-colors"
    >
      <div className="flex items-center gap-2.5 overflow-hidden">
        <ShieldAlert className="w-4 h-4 text-[var(--warn)] dark:text-[var(--warn)] shrink-0" aria-hidden="true" />
        <span className="min-w-0">
          {health.status === 'never' ? t('ledgerBackupReminder.youveNeverExportedBackupExport') : t('ledgerBackupReminder.lastBackupWasDaysAgo', { daysSinceLastBackup: health.daysSinceLastBackup ?? '' })}
        </span>
      </div>

      <div className="flex items-center gap-2 shrink-0 ml-3">
        <button
          onClick={handleGoToBackup}
          id="btn-backup-reminder-export"
          className="inline-flex items-center gap-1.5 px-2.5 py-0.5 bg-[var(--warn)]/20 hover:bg-[var(--warn)]/30 text-[var(--warn)] dark:text-[var(--warn)] border border-[var(--warn-line)]/30 rounded text-xs font-semibold transition"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{t('ledgerBackupReminder.exportBackup')}</span>
        </button>
        <button
          onClick={() => setIsDismissed(true)}
          id="btn-backup-reminder-dismiss"
          aria-label={t('ledgerBackupReminder.dismissBackupReminder')}
          className="p-1 hover:bg-[var(--warn)]/20 rounded text-[var(--warn)] dark:text-[var(--warn)]/80 hover:text-[var(--warn)] dark:hover:text-[var(--warn)] transition"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>}

  </>
  );
};

export default LedgerBackupReminder;
