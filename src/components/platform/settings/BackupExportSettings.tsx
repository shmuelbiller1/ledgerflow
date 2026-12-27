import { runCommand, commandErrorMessage, ServerCommandError } from '../../../lib/runCommand';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { useState, useRef, useEffect, useLayoutEffect, type ChangeEvent } from 'react';
import { createPortal } from 'react-dom';
import { Download, Database, FileSpreadsheet, Archive, AlertCircle, Upload } from 'lucide-react';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { currentIdentity, useAuthStore } from '../../../stores/useAuthStore';
import { useDataNeedsStore } from '../../../stores/useDataNeedsStore';
import { toast } from 'sonner';
import { getLocalDateISO } from '../../../lib/utils';
import { recordBackupCompleted } from '../../../lib/ledgerBackupHealth';
import { isPostable } from '../../../lib/txFilters';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useDialog } from '../../../hooks/useDialog';
import { saveBlob } from '../../../hooks/useServerExport';
import AsyncButton from '../../ui/AsyncButton';
import WorkspaceExportDialog from './WorkspaceExportDialog';
import WorkspaceArchiveExport from './WorkspaceArchiveExport';
import AccountArchive from './AccountArchive';
import YearEndArchiveExport from './YearEndArchiveExport';
import IifListExport from './IifListExport';
import SaftLedgerExport from './SaftLedgerExport';
import { backupChecksum, backupFromWorkspaceArchive, verifiedBackupCollections, type JsonObject } from '../../../lib/workspaceArchive';
import { BRAND } from '../../../config/brand';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';
import { serverAnswer } from '../../../locales/serverAnswer';

interface RestoreFile { name: string; text: string }

const outlineAction = 'min-h-11 hover:bg-[var(--brass-soft)] hover:text-[var(--brass-text)]';

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function downloadJson(payload: unknown, name: 'backup' | 'partial-export', workspaceId: string) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  saveBlob(blob, `${BRAND.fileSlug}-${name}-${workspaceId.replace(/[^a-zA-Z0-9_-]/g, '_')}-${getLocalDateISO()}.json`);
}

/** Browser records can be lazy or capped. This is a convenience export, never a restore source. */
async function partialCopy(workspaceId: string) {
  const state = useLedgerStore.getState();
  const payload = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    workspace: { id: workspaceId },
    transactions: state.transactions,
    accounts: state.accounts,
    projects: state.projects,
    budgets: state.budgets,
    vendors: state.vendors,
    customers: state.customers,
    invoices: state.invoices,
    bills: state.bills,
    inventory: state.inventory,
    assets: state.assets,
    recurringRules: state.recurring,
    employees: state.employees,
    payRuns: state.payRuns,
    taxRates: state.taxRates,
    partners: state.partners,
    reconciliations: state.reconciliations,
    autoRules: state.autoRules,
    metadata: {
      transactionCount: state.transactions.filter(isPostable).length,
      totalCount: state.transactions.length,
      currency: state.baseCurrency || openBooksCurrency(),
      serverAuthoritative: false,
    },
  };
  return { ...payload, metadata: { ...payload.metadata, checksum: await backupChecksum(payload) } };
}

async function readRestoreFile(file: File, workspaceId: string): Promise<RestoreFile> {
  const archive = /\.zip$/i.test(file.name)
    ? await backupFromWorkspaceArchive(new Uint8Array(await file.arrayBuffer()))
    : null;
  const text = archive ? archive.text : await file.text();
  const payload: unknown = archive ? archive.backup : JSON.parse(text);
  if (!isObject(payload) || !isObject(payload.metadata)) throw new Error(settingsImportWords.t('backupExportSettings.chooseWorkspaceBackupJsonFile'));
  const metadata = payload.metadata;
  if (metadata.serverAuthoritative === false) {
    throw new Error(settingsImportWords.t('backupExportSettings.partialBrowserCopyCannotBe'));
  }
  if ((payload.schemaVersion !== 1 && payload.schemaVersion !== '1') || typeof metadata.checksum !== 'string') {
    throw new Error(settingsImportWords.t('backupExportSettings.invalidBackupFormatUnsupportedSchema'));
  }
  if (!archive && metadata.checksum !== await backupChecksum({ ...payload, metadata })) {
    throw new Error(settingsImportWords.t('backupExportSettings.backupFileCorruptedChecksumVerification'));
  }
  if (!Array.isArray(payload.transactions) || !Array.isArray(payload.accounts)) {
    throw new Error(settingsImportWords.t('backupExportSettings.backupFileInvalidMissingCore'));
  }
  if (payload.workspace !== undefined && (!isObject(payload.workspace) || payload.workspace.id !== workspaceId)) {
    throw new Error(settingsImportWords.t('backupExportSettings.backupBelongsDifferentWorkspaceSwitch'));
  }
  return { name: file.name, text };
}

export default function BackupExportSettings() {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const identity = useAuthStore(() => currentIdentity());
  const role = useCurrentRole();
  // Discard staged files as well as feedback when switching books, session or role.
  return <BackupExportSettingsBody key={JSON.stringify([workspaceId, identity, role])}
    workspaceId={workspaceId} identity={identity} canRestore={Boolean(identity && workspaceId && role === 'owner')} />;
}

function BackupExportSettingsBody({ workspaceId, identity, canRestore }: {
  workspaceId: string | null; identity: string | null; canRestore: boolean;
}) {
  const t = useArea(settingsImportWords);
  const [exportOpen, setExportOpen] = useState(false);
  useEffect(() => {
    const open = () => {
      const url = new URL(window.location.href);
      if (url.searchParams.get('exportDialog') === '1') {
        url.searchParams.delete('exportDialog');
        window.history.replaceState(null, '', url);
        setExportOpen(true);
      }
    };
    open();
    window.addEventListener('ledgerflow:open-export', open);
    return () => window.removeEventListener('ledgerflow:open-export', open);
  }, []);
  const workspaceName = useAuthStore(s => s.getCurrentWorkspace()?.name || s.currentWorkspaceId);
  const [exportError, setExportError] = useState('');
  const [reminderNotice, setReminderNotice] = useState('');
  const [offerPartial, setOfferPartial] = useState(false);
  const [reading, setReading] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState('');
  const [unmatchedAttachments, setUnmatchedAttachments] = useState(0);
  const [restoreFile, setRestoreFile] = useState<RestoreFile | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileReadPending = useRef(false);
  const restorePending = useRef(false);
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const isCurrent = () => active.current && currentIdentity() === identity
    && useAuthStore.getState().currentWorkspaceId === workspaceId;

  const exportJSON = async () => {
    if (!isCurrent()) return;
    setExportError('');
    setReminderNotice('');
    setOfferPartial(false);
    const { user, isGuest } = useAuthStore.getState();
    if (!workspaceId || !user) {
      setExportError(t('backupExportSettings.signOpenWorkspaceDownloadFull'));
      setOfferPartial(Boolean(workspaceId && isGuest));
      return;
    }

    let payload: unknown;
    try {
      const token = await user.getIdToken();
      if (!isCurrent()) return;
      payload = await runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/export`, token });
    } catch (error) {
      if (!isCurrent()) return;
      setExportError(commandErrorMessage(error, uiLanguageNow()));
      // Service outages and network failures can offer a different file; an access refusal cannot.
      setOfferPartial(error instanceof ServerCommandError ? error.status >= 500 : error instanceof TypeError);
      return;
    }
    if (!isCurrent()) return;

    try {
      const collections = await verifiedBackupCollections(payload, workspaceId);
      if (!isCurrent()) return;
      if (!collections.transactions || !collections.accounts) throw new Error(t('backupExportSettings.serverBackupMissingItsLedger'));
      downloadJson(payload, 'backup', workspaceId);
    } catch (error) {
      if (isCurrent()) setExportError(commandErrorMessage(error, uiLanguageNow()));
      return;
    }
    // The browser can start a download, but cannot verify that the file was saved to disk.
    try {
      recordBackupCompleted(workspaceId);
    } catch {
      setReminderNotice(t('backupExportSettings.backupDownloadStartedButReminder'));
      return;
    }
    toast.success(t('backupExportSettings.fullBackupDownloadStartedKeep'));
  };

  const exportPartial = async () => {
    if (!workspaceId || !offerPartial || !isCurrent()) return;
    if (useDataNeedsStore.getState().loadedWorkspaceId !== workspaceId) {
      setExportError(t('backupExportSettings.workspacesRecordsNotLoadedBrowser'));
      return;
    }
    try {
      const payload = await partialCopy(workspaceId);
      if (!isCurrent()) return;
      downloadJson(payload, 'partial-export', workspaceId);
      toast.warning(t('backupExportSettings.partialCopyDownloadStartedCannot'));
    } catch (error) {
      if (isCurrent()) setExportError(t('backupExportSettings.partialCopyCouldNotBe', { commandErrorMessage: commandErrorMessage(error, uiLanguageNow()) }));
    }
  };

  const handleFileSelect = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = ''; // allow selecting the same file after cancellation or refusal
    if (!file || !workspaceId || !canRestore || !isCurrent() || fileReadPending.current || restoreFile || restorePending.current) return;
    fileReadPending.current = true;
    setReading(true);
    setRestoreError('');
    setUnmatchedAttachments(0);
    try {
      const selection = await readRestoreFile(file, workspaceId);
      if (isCurrent()) setRestoreFile(selection);
    } catch (error) {
      if (isCurrent()) setRestoreError(error instanceof SyntaxError ? t('backupExportSettings.backupNotReadableJson') : commandErrorMessage(error, uiLanguageNow()));
    } finally {
      fileReadPending.current = false;
      if (isCurrent()) setReading(false);
    }
  };

  const closeRestore = () => { if (!restorePending.current) setRestoreFile(null); };
  const { dialogProps, titleId } = useDialog(closeRestore, Boolean(restoreFile));

  const confirmRestore = async () => {
    if (!restoreFile || !workspaceId || !canRestore || !isCurrent() || restorePending.current) return;
    restorePending.current = true;
    // Neither action is available once sent. Keep focus inside the modal while waiting.
    dialogProps.ref.current?.focus();
    setRestoring(true);
    let sent = false;
    try {
      const token = await useAuthStore.getState().user?.getIdToken();
      if (!isCurrent()) return;
      if (!token) throw new Error(t('backupExportSettings.signAgainBeforeRestoringWorkspace'));
      sent = true;
      // Preserve the original JSON (including checksum/signature) of either the JSON file or archive.
      const result = await runCommand({
        path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/restore`,
        method: 'POST', token, rawBody: restoreFile.text,
      });
      if (!isCurrent()) return;
      if (!isObject(result) || result.success !== true) throw new Error(t('backupExportSettings.noRestoreResultReceived'));
      const attachments = result.attachments;
      if (isObject(attachments) && Array.isArray(attachments.missing)) {
        setUnmatchedAttachments(attachments.missing.length);
      }
      toast.success(serverAnswer(result.message) || t('backupExportSettings.workspaceRestored'));
    } catch (error) {
      if (isCurrent()) {
        // The request might have committed even when the answer was lost. Never suggest a blind retry.
        const refused = error instanceof ServerCommandError && error.status >= 400 && error.status < 500;
        setRestoreError(sent && !refused
          ? t('backupExportSettings.couldNotConfirmWhetherRestore')
          : commandErrorMessage(error, uiLanguageNow()));
      }
    } finally {
      restorePending.current = false;
      if (isCurrent()) {
        setRestoring(false);
        setRestoreFile(null);
      }
    }
  };

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      {exportOpen && <WorkspaceExportDialog onClose={() => setExportOpen(false)} />}
      {restoreFile && createPortal(
        <div {...dialogProps} aria-describedby={`${titleId}-warning`} className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4">
          <div className="max-h-[90dvh] w-full max-w-lg rounded-xl border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] shadow-xl flex flex-col overflow-hidden">
            <div className="order-2 flex flex-wrap justify-end gap-2 border-t border-[var(--line)] px-5 py-4">
              <AsyncButton type="button" variant="outline" className={outlineAction} disabled={restoring} onClick={closeRestore}>{t('backupExportSettings.cancel')}</AsyncButton>
              <AsyncButton type="button" variant="danger" className="min-h-11 text-[var(--neg)] hover:bg-[var(--surface)] hover:underline" loading={restoring} loadingText={t('backupExportSettings.restoring')} onClick={confirmRestore}>
                {t('backupExportSettings.replaceWorkspaceRecords')}
              </AsyncButton>
            </div>
            <div role="region" aria-labelledby={titleId} tabIndex={0} className="order-1 min-h-0 overflow-y-auto p-5 space-y-4">{/* NOSONAR: S6845 — focusable scrollable dialog body */}
              <h2 id={titleId} className="text-lg font-bold">{t('backupExportSettings.restoreBackup')}</h2>
              <p className="break-words text-sm">{fillNodes(t('backupExportSettings.file'), { part: <strong><bdi>{restoreFile.name}</bdi></strong> })}</p>
              <p id={`${titleId}-warning`} className="break-words text-sm">
                {fillNodes(t('backupExportSettings.restoreReplacesRecordsChangesMade'), { part: <strong><bdi>{workspaceName}</bdi></strong> })}
              </p>
              {restoring && <p role="status" className="text-sm text-[var(--muted)]">{t('backupExportSettings.waitRestoreResultBeforeTrying')}</p>}
            </div>
          </div>
        </div>, document.body,
      )}
      <div className="flex items-center gap-4 border-b border-[var(--line)] pb-6">
        <div className="h-12 w-12 bg-[var(--brass)]/10 text-[var(--brass-text)] rounded-xl flex items-center justify-center">
          <Database aria-hidden="true" size={24} />
        </div>
        <div>
          <h2 className="text-xl font-bold text-[var(--text)]">{t('backupExportSettings.backupExport')}</h2>
          <p className="text-[var(--muted)] dark:text-[var(--faint)]">{t('backupExportSettings.securelyExportYourDataBackups')}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <section aria-label={t('backupExportSettings.fullWorkspaceBackup')} className="bg-[var(--surface)] border border-[var(--line)] rounded-xl p-6">
          <div className="flex items-center gap-3 mb-4">
            <Archive aria-hidden="true" className="text-[var(--faint)]" size={24} />
            <h3 className="font-bold text-[var(--text)]">{t('backupExportSettings.fullWorkspaceBackup')}</h3>
          </div>
          <p className="mb-4 text-sm text-[var(--muted)]">
            {t('backupExportSettings.downloadSnapshotYourBooksSettings')}
          </p>
          <AsyncButton type="button" onClick={exportJSON} loadingText={t('backupExportSettings.preparingBackup')}
            className="min-h-11 w-full text-[var(--ink)] hover:bg-[var(--brass)] hover:underline"
            icon={<Download aria-hidden="true" size={16} />}>
            {t('backupExportSettings.exportJsonBackup')}
          </AsyncButton>
          {exportError && <p role="alert" className="mt-3 text-sm text-[var(--neg)]">{t('backupExportSettings.fullBackupCouldNotBe')} {exportError}</p>}
          {reminderNotice && <p role="status" className="mt-3 text-sm text-[var(--muted)]">{reminderNotice}</p>}
          {offerPartial && (
            <div className="mt-4 space-y-2 border-t border-[var(--line)] pt-3">
              <p className="text-sm text-[var(--muted)]">{t('backupExportSettings.partialCopyContainsOnlyData')}</p>
              <AsyncButton type="button" variant="outline" onClick={exportPartial} loadingText={t('backupExportSettings.preparingBackup')} className={`${outlineAction} w-full`}>{t('backupExportSettings.downloadPartialCopy')}</AsyncButton>
            </div>
          )}
        </section>

        <div className="bg-[var(--surface)] border border-[var(--line)] rounded-xl p-6">
          <div className="flex items-center gap-3 mb-4">
            <FileSpreadsheet aria-hidden="true" className="text-[var(--pos)]" size={24} />
            <h3 className="font-bold text-[var(--text)]">{t('backupExportSettings.dataExports')}</h3>
          </div>
          <p className="text-sm text-[var(--muted)] dark:text-[var(--faint)] mb-6 min-h-[40px]">
            {t('backupExportSettings.choosePostedLedgerLinesComplete')}
          </p>
          <button 
            onClick={() => setExportOpen(true)}
            className="w-full flex items-center justify-center gap-2 px-4 py-2 bg-[var(--pos)] hover:bg-[var(--pos)] text-[var(--on-pos)] rounded-lg text-sm font-medium transition-colors"
          >
            <Download aria-hidden="true" size={16} />
            {t('backupExportSettings.chooseExport')}
          </button>
        </div>

        <WorkspaceArchiveExport />
        <AccountArchive />

        <YearEndArchiveExport />

        <IifListExport />

        <SaftLedgerExport />

        <div className="bg-[var(--surface)] border border-[var(--line)] rounded-xl p-6">
          <div className="flex items-center gap-3 mb-4">
            <Upload aria-hidden="true" className="text-[var(--neg)]" size={24} />
            <h3 className="font-bold text-[var(--text)]">{t('backupExportSettings.restoreBackup2')}</h3>
          </div>
          <p className="mb-4 text-sm text-[var(--muted)]">
            {t('backupExportSettings.chooseFullJsonBackupWorkspace')}
          </p>
          <input aria-label={t('backupExportSettings.restoreBackupFile')} type="file" ref={fileInputRef} onChange={handleFileSelect}
            accept=".json,.zip" className="hidden" disabled={!canRestore} />
          <AsyncButton type="button" variant="outline" className={`${outlineAction} w-full`}
            disabled={!canRestore || reading} loading={reading} loadingText={t('backupExportSettings.checkingBackup')}
            icon={<Upload aria-hidden="true" size={16} />}
            onClick={event => {
              if (!isCurrent() || fileReadPending.current || restoreFile) return;
              event.currentTarget.focus();
              fileInputRef.current?.click();
            }}>
            {t('backupExportSettings.restoreWorkspace')}
          </AsyncButton>
          {!canRestore && <p className="mt-2 text-sm text-[var(--muted)]">{t('backupExportSettings.onlySignedWorkspaceOwnerCan')}</p>}
          {restoreError && <p role="alert" className="mt-2 text-sm text-[var(--neg)]">{restoreError}</p>}
          {unmatchedAttachments > 0 && <p role="status" className="mt-2 text-sm text-[var(--muted)]">
            {fillNodes(t('backupExportSettings.recordsWereRestoredAttachmentsNot'), { unmatchedAttachments: <strong>{unmatchedAttachments}</strong> })}
          </p>}
        </div>
      </div>

      <div className="bg-[var(--warn)]/10 border border-[var(--warn-line)]/20 rounded-xl p-4 flex gap-4">
        <AlertCircle aria-hidden="true" className="text-[var(--warn)] shrink-0 mt-0.5" size={20} />
        <div>
          <h4 className="font-bold text-[var(--warn)] text-sm">{t('backupExportSettings.accountantAccessQboExport')}</h4>
          <p className="text-sm text-[var(--warn)]/80 mt-1">
            {t('backupExportSettings.needDirectIifQuickbooksFormatted')}
          </p>
        </div>
      </div>
    </div>
  );
}
