/**
 * FLO-5: the whole-account archive on Settings → Backup & Export. Download every workspace you own, its
 * files, Flo memory and your templates in one signed file; import one archived workspace into the workspace
 * that is open now (you must own it). What is never carried (members, keys, bank connections, sign-in) is listed.
 */
import { useRef, useState, type ChangeEvent } from 'react';
import { Archive, Download, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { runCommand, commandErrorMessage, ServerCommandError } from '../../../lib/runCommand';
import { importRequestFits } from '../../../lib/archiveImportSize';
import { runNamedCommand } from '../../../lib/commandByName';
import { failed, ok, type ActionResult } from '../../../lib/serverAction';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { saveBlob } from '../../../hooks/useServerExport';
import { getLocalDateISO } from '../../../lib/utils';
import { BRAND } from '../../../config/brand';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';

type ArchiveFile = { kind?: string; schemaVersion?: number; workspaces?: Array<{ id: string; name: string; tooLargeToImport?: boolean }>; templates?: unknown; templatesSignature?: string; notInArchive?: Record<string, string> };

export default function AccountArchive() {
  const t = useArea(settingsImportWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const signedIn = useAuthStore(s => Boolean(s.user?.uid) && !s.isGuest);
  const owner = useCurrentRole() === 'owner';
  const [busy, setBusy] = useState<'download' | 'import' | null>(null);
  const [loaded, setLoaded] = useState<{ archive: unknown; parsed: ArchiveFile } | null>(null);
  const [from, setFrom] = useState('');
  const [error, setError] = useState('');
  // each file choice gets a number; an older read that finishes later is dropped (CodeRabbit #1072)
  const readGeneration = useRef(0);
  const importPending = useRef(false);
  if (!signedIn) return null;

  const download = async () => {
    setBusy('download'); setError('');
    try {
      // the person who asked; if someone else is signed in by the time it arrives, nothing is saved (Codex #1072)
      const askedBy = useAuthStore.getState().user?.uid;
      const archive = await runCommand<unknown>({ path: '/api/v1/account/archive' });
      const now = useAuthStore.getState();
      if (!askedBy || now.user?.uid !== askedBy || now.isGuest) return;
      saveBlob(new Blob([JSON.stringify(archive)], { type: 'application/json' }), `${BRAND.fileSlug}-archive-${getLocalDateISO()}.json`);
      toast.success(t('accountArchive.yourFullArchiveWasDownloaded'));
    } catch (err) {
      setError(t('accountArchive.archiveCouldNotBeMade', { commandErrorMessage: commandErrorMessage(err) }));
    } finally { setBusy(null); }
  };

  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    setError(''); setLoaded(null);
    const generation = ++readGeneration.current;
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const archive = JSON.parse(await file.text()) as unknown;
      if (generation !== readGeneration.current) return;
      const parsed = archive as ArchiveFile;
      if (parsed?.kind !== 'ledgerflow-account-archive' || !Array.isArray(parsed.workspaces)) throw new Error(t('accountArchive.notArchive'));
      // every listed workspace must be a real entry, or the chooser below could not show it (CodeRabbit #1072)
      if (!parsed.workspaces.every(w => w !== null && typeof w === 'object' && typeof w.id === 'string' && typeof w.name === 'string')) throw new Error(t('accountArchive.notArchive'));
      setLoaded({ archive, parsed });
      setFrom(parsed.workspaces[0]?.id ?? '');
    } catch {
      if (generation !== readGeneration.current) return;
      setError(t('accountArchive.fileNotFullAccountArchive'));
    }
  };

  const importNow = async (): Promise<ActionResult> => {
    if (!loaded || !workspaceId) return failed(t('accountArchive.chooseArchiveFirst'));
    if (busy || importPending.current) return failed(t('accountArchive.importAlreadyRunning'));
    // an archive with no workspaces of its own (only personal templates) restores the templates alone (Codex #1072)
    const templatesOnly = !(loaded.parsed.workspaces?.length);
    if (!templatesOnly && !from) return failed(t('accountArchive.chooseArchivedWorkspaceFirst'));
    // only the chosen workspace (it carries its own signature) and the templates are sent, so a big account still fits
    const { parsed } = loaded;
    const archive = { kind: parsed.kind, schemaVersion: parsed.schemaVersion, workspaces: templatesOnly ? [] : (parsed.workspaces ?? []).filter(w => w.id === from),
      templates: parsed.templates, templatesSignature: parsed.templatesSignature };
    const body = templatesOnly ? { archive } : { archive, from };
    // the whole request, templates included, must fit the server's limit (CodeRabbit #1072)
    if (!importRequestFits(body)) {
      const message = t('accountArchive.importLargerThan50Mb');
      setError(message);
      return failed(message);
    }
    const name = loaded.parsed.workspaces?.find(w => w.id === from)?.name ?? from;
    if (!window.confirm(templatesOnly ? t('accountArchive.restoreYourPersonalTemplatesFrom')
      : t('accountArchive.replaceRecordsWorkspaceOpenNow', { name }))) return failed(t('accountArchive.importCancelled'));
    importPending.current = true;
    setBusy('import'); setError('');
    let sent = false;
    try {
      sent = true;
      const result = await runNamedCommand<{ workspaces: Array<{ files: number; floMessages: number }>; templates: number }>('account.importarchive',
        body, { workspaceId });
      const w = result.workspaces[0];
      toast.success(t('accountArchive.importedBooksFileSFlo', { files: w?.files ?? 0, floMessages: w?.floMessages ?? 0, templates: result.templates }));
      setLoaded(null);
      return ok(undefined);
    } catch (err) {
      // the import may have finished even when its answer was lost: only a refusal means nothing changed (Codex #1072)
      const refused = err instanceof ServerCommandError && err.status >= 400 && err.status < 500;
      setError(sent && !refused
        ? t('accountArchive.couldNotConfirmWhetherImport')
        : t('accountArchive.archiveCouldNotBeImported', { commandErrorMessage: commandErrorMessage(err) }));
      return failed(err);
    } finally { importPending.current = false; setBusy(null); }
  };

  return <section className="rounded-xl border border-[var(--line)] p-4 space-y-3" aria-labelledby="account-archive-title">
    <h3 id="account-archive-title" className="flex items-center gap-2 font-semibold text-[var(--text)]"><Archive aria-hidden="true" size={18} /> {t('accountArchive.fullAccountArchive')}</h3>
    <p className="text-sm text-[var(--muted)]">{t('accountArchive.oneFileEveryWorkspaceYou', { name: BRAND.name })}</p>
    {error && <p role="alert" className="text-sm text-[var(--neg)] dark:text-[var(--neg)]">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={download} disabled={busy !== null} aria-busy={busy === 'download' || undefined} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">
        <Download aria-hidden="true" size={16} /> {busy === 'download' ? t('accountArchive.downloadingFullArchive') : t('accountArchive.downloadFullArchive')}</button>
      {owner && <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">
        <Upload aria-hidden="true" size={16} /> {t('accountArchive.importIntoWorkspace')}
        <input type="file" accept="application/json,.json" className="sr-only" onChange={choose} disabled={busy !== null} /></label>}
    </div>
    {loaded && <div className="space-y-2 text-sm">
      <label className="flex flex-wrap items-center gap-2">{t('accountArchive.archivedWorkspace')}
        <select value={from} onChange={e => setFrom(e.target.value)} className="input-field min-h-11 rounded border border-[var(--line)] bg-[var(--surface)] px-2">
          {loaded.parsed.workspaces?.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select></label>
      {loaded.parsed.workspaces?.find(w => w.id === from)?.tooLargeToImport && <p role="alert" className="text-[var(--neg)] dark:text-[var(--neg)]">
        {t('accountArchive.workspaceLargerThanOneUpload')}</p>}
      {!loaded.parsed.workspaces?.length && <p>{t('accountArchive.archiveHoldsNoWorkspacesYou')}</p>}
      <button type="button" onClick={importNow} disabled={busy !== null || (Boolean(loaded.parsed.workspaces?.length) && !from) || Boolean(loaded.parsed.workspaces?.find(w => w.id === from)?.tooLargeToImport)} aria-busy={busy === 'import' || undefined} className="min-h-11 rounded-lg bg-[var(--brass)] px-4 font-semibold text-[var(--on-brass)] disabled:opacity-50">{busy === 'import' ? t('accountArchive.importing') : t('accountArchive.import')}</button>
    </div>}
  </section>;
}
