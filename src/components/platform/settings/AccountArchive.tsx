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

type ArchiveFile = { kind?: string; schemaVersion?: number; workspaces?: Array<{ id: string; name: string; tooLargeToImport?: boolean }>; templates?: unknown; templatesSignature?: string; notInArchive?: Record<string, string> };

export default function AccountArchive() {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const signedIn = useAuthStore(s => Boolean(s.user?.uid) && !s.isGuest);
  const owner = useCurrentRole() === 'owner';
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState<{ archive: unknown; parsed: ArchiveFile } | null>(null);
  const [from, setFrom] = useState('');
  const [error, setError] = useState('');
  // each file choice gets a number; an older read that finishes later is dropped (CodeRabbit #1072)
  const readGeneration = useRef(0);
  if (!signedIn) return null;

  const download = async () => {
    setBusy(true); setError('');
    try {
      // the person who asked; if someone else is signed in by the time it arrives, nothing is saved (Codex #1072)
      const askedBy = useAuthStore.getState().user?.uid;
      const archive = await runCommand<unknown>({ path: '/api/v1/account/archive' });
      const now = useAuthStore.getState();
      if (!askedBy || now.user?.uid !== askedBy || now.isGuest) return;
      saveBlob(new Blob([JSON.stringify(archive)], { type: 'application/json' }), `${BRAND.fileSlug}-archive-${getLocalDateISO()}.json`);
      toast.success('Your full archive was downloaded. Keep it somewhere safe.');
    } catch (err) {
      setError(`The archive could not be made: ${commandErrorMessage(err)}`);
    } finally { setBusy(false); }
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
      if (parsed?.kind !== 'ledgerflow-account-archive' || !Array.isArray(parsed.workspaces)) throw new Error('not an archive');
      // every listed workspace must be a real entry, or the chooser below could not show it (CodeRabbit #1072)
      if (!parsed.workspaces.every(w => w !== null && typeof w === 'object' && typeof w.id === 'string' && typeof w.name === 'string')) throw new Error('not an archive');
      setLoaded({ archive, parsed });
      setFrom(parsed.workspaces[0]?.id ?? '');
    } catch {
      if (generation !== readGeneration.current) return;
      setError('This file is not a full account archive. Use the file from “Download full archive”.');
    }
  };

  const importNow = async (): Promise<ActionResult> => {
    if (!loaded || !workspaceId) return failed('Choose an archive first');
    // an archive with no workspaces of its own (only personal templates) restores the templates alone (Codex #1072)
    const templatesOnly = !(loaded.parsed.workspaces?.length);
    if (!templatesOnly && !from) return failed('Choose an archived workspace first');
    // only the chosen workspace (it carries its own signature) and the templates are sent, so a big account still fits
    const { parsed } = loaded;
    const archive = { kind: parsed.kind, schemaVersion: parsed.schemaVersion, workspaces: templatesOnly ? [] : (parsed.workspaces ?? []).filter(w => w.id === from),
      templates: parsed.templates, templatesSignature: parsed.templatesSignature };
    const body = templatesOnly ? { archive } : { archive, from };
    // the whole request, templates included, must fit the server's limit (CodeRabbit #1072)
    if (!importRequestFits(body)) {
      const message = 'This import is larger than the 50 MB that can be sent at once (the workspace and your templates together). Nothing was changed.';
      setError(message);
      return failed(message);
    }
    const name = loaded.parsed.workspaces?.find(w => w.id === from)?.name ?? from;
    if (!window.confirm(templatesOnly ? 'Restore your personal templates from the archive?'
      : `Replace the records of the workspace open now with “${name}” from the archive? Its files and your Flo memory come back too.`)) return failed('Import cancelled');
    setBusy(true); setError('');
    let sent = false;
    try {
      sent = true;
      const result = await runNamedCommand<{ workspaces: Array<{ files: number; floMessages: number }>; templates: number }>('account.importarchive',
        body, { workspaceId });
      const w = result.workspaces[0];
      toast.success(`Imported: the books, ${w?.files ?? 0} file(s), ${w?.floMessages ?? 0} Flo message(s) and ${result.templates} template(s). Reload to see them.`);
      setLoaded(null);
      return ok(undefined);
    } catch (err) {
      // the import may have finished even when its answer was lost: only a refusal means nothing changed (Codex #1072)
      const refused = err instanceof ServerCommandError && err.status >= 400 && err.status < 500;
      setError(sent && !refused
        ? 'Could not confirm whether the import finished. Reload and check this workspace before trying again.'
        : `The archive could not be imported; nothing was changed: ${commandErrorMessage(err)}`);
      return failed(err);
    } finally { setBusy(false); }
  };

  return <section className="rounded-xl border border-[var(--line)] p-4 space-y-3" aria-labelledby="account-archive-title">
    <h3 id="account-archive-title" className="flex items-center gap-2 font-semibold text-[var(--text)]"><Archive aria-hidden="true" size={18} /> Full account archive</h3>
    <p className="text-sm text-[var(--muted)]">One file with every workspace you own: the books, attached files, settings, your Flo memory and your templates,
      signed by {BRAND.name} so a changed file is refused. You can delete your account, sign up again and import it.
      Not carried: members and invitations, API keys, bank and payment connections, your password and two-step sign-in, and workspaces you only belong to.</p>
    {error && <p role="alert" className="text-sm text-[var(--neg)] dark:text-[var(--neg)]">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={download} disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">
        <Download aria-hidden="true" size={16} /> Download full archive</button>
      {owner && <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">
        <Upload aria-hidden="true" size={16} /> Import into this workspace
        <input type="file" accept="application/json,.json" className="sr-only" onChange={choose} disabled={busy} /></label>}
    </div>
    {loaded && <div className="space-y-2 text-sm">
      <label className="flex flex-wrap items-center gap-2">Archived workspace
        <select value={from} onChange={e => setFrom(e.target.value)} className="input-field min-h-11 rounded border border-[var(--line)] bg-[var(--surface)] px-2">
          {loaded.parsed.workspaces?.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select></label>
      {loaded.parsed.workspaces?.find(w => w.id === from)?.tooLargeToImport && <p role="alert" className="text-[var(--neg)] dark:text-[var(--neg)]">
        This workspace is larger than one upload can carry (about 48 MB, mostly attached files). It is saved in the archive, but it cannot be imported in one piece yet.</p>}
      {!loaded.parsed.workspaces?.length && <p>This archive holds no workspaces you owned, only your personal templates. Import restores the templates.</p>}
      <button type="button" onClick={importNow} disabled={busy || (Boolean(loaded.parsed.workspaces?.length) && !from) || Boolean(loaded.parsed.workspaces?.find(w => w.id === from)?.tooLargeToImport)} className="min-h-11 rounded-lg bg-[var(--brass)] px-4 font-semibold text-[var(--on-brass)] disabled:opacity-50">Import</button>
    </div>}
  </section>;
}
