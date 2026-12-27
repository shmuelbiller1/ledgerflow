/**
 * J-8 / J-9 (Agent #11): Settings → Backup & Export → "Download everything for <year>".
 *
 * A ZIP of that year's CSV exports plus the PDFs of that year's invoices, for a year-end hand-over to
 * an accountant. It is built only from exports that already exist: the checksum-verified server backup
 * (the same source as the workspace archive, never the browser cache), the shared CSV writer, the
 * existing `POST /api/v1/documents/zip` batch PDF route (J-9), `readStoredZip`, and `makeStoredZip`.
 * The plan — which files, which rows — is computed by `planYearArchive` in src/lib/yearEndArchive.ts,
 * so the file list can be tested without a browser.
 *
 * Honest limits, said on the screen: the plan is shown before anything downloads; a record with no date
 * is counted, not silently included; members, API keys, bank connections and the audit trail are not in
 * the server backup and so are not here either.
 */
import { useState } from 'react';
import { commonWords } from '../../../locales/areas/common';

import { Archive, Download, FileSpreadsheet } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { getLocalDateISO } from '../../../lib/utils';
import { BRAND } from '../../../config/brand';
import { verifiedBackupCollections, makeStoredZip } from '../../../lib/workspaceArchive';
import type { ZipEntry } from '../../../lib/workspaceArchive';
import { readVerifiedBackup, saveBlob, useServerExport } from '../../../hooks/useServerExport';
import {
  buildYearArchiveCsvEntries, fetchYearArchivePdfBatches, planYearArchive, withPdfOutcome, type YearArchivePlan,
} from '../../../lib/yearEndArchive';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';

const thisYear = () => Number(getLocalDateISO().slice(0, 4));

export default function YearEndArchiveExport() {
  const scope = useAuthStore(s => `${String(s.user?.uid || 'guest')}:${String(s.currentWorkspaceId || 'none')}`);
  return <YearEndArchiveExportBody key={scope} />;
}

function YearEndArchiveExportBody() {
  const t = useArea(settingsImportWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const uid = useAuthStore(s => s.user?.uid);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const role = useCurrentRole();
  const [year, setYear] = useState(thisYear);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [plan, setPlan] = useState<YearArchivePlan | null>(null);
  const allowed = !isGuest && role === 'owner' && Boolean(uid && workspaceId);
  const failure = t('workspaceArchiveExport.serverExportFailedNoIncomplete');

  /**
   * Reads the verified backup and posts the plan, so the owner sees the file list before downloading.
   *
   * This is its own guarded run rather than `start`, because the person may preview and download in either
   * order and the preview must not be blocked by a `plan` it has not set yet.
   */
  const previewExport = useServerExport({
    allowed, setBusy, setError, failure,
    run: async ({ workspaceId: selectedId, signal, stillHere }) => {
      const body = await readVerifiedBackup(selectedId, signal, failure);
      if (!stillHere()) return;
      const collections = await verifiedBackupCollections(body, selectedId);
      if (!stillHere()) return;
      setPlan(planYearArchive(collections, { year }));
    },
  });

  const { start: download, cancel } = useServerExport({
    allowed, setBusy, setError, failure,
    run: async ({ workspaceId: selectedId, uid: startedUid, signal, stillHere }) => {
      if (!plan) return;
      const body = await readVerifiedBackup(selectedId, signal, failure);
      if (!stillHere()) return;
      const collections = await verifiedBackupCollections(body, selectedId);
      if (!stillHere()) return;
      const current = planYearArchive(collections, { year });
      let entries: ZipEntry[] = buildYearArchiveCsvEntries(collections, current);

      // J-9: the year's invoice PDFs in bounded batches via POST /api/v1/documents/zip, unpacked by readStoredZip
      const batchResult = await fetchYearArchivePdfBatches({
        workspaceId: selectedId,
        plan: current,
        getToken: async () => {
          const live = useAuthStore.getState();
          if (live.currentWorkspaceId !== selectedId || live.user?.uid !== startedUid || !live.user) return '';
          return live.user.getIdToken();
        },
        signal,
        onProgress: line => { if (stillHere()) setProgress(line); },
      });

      // cancelled, workspace changed, or screen closed while reading: download nothing
      if (batchResult.aborted || !stillHere()) return;
      entries.push(...batchResult.entries);
      entries = withPdfOutcome(entries, current, batchResult.pdfCount, batchResult.missing);

      saveBlob(
        makeStoredZip(entries),
        `${BRAND.fileSlug}-${year}-archive-${selectedId.replace(/[^a-zA-Z0-9_-]/g, '_')}.zip`,
        10_000,
      );
      toast.success(batchResult.missing.length ? t('yearEndArchiveExport.archivedCsvFileSInvoice', { year, value: entries.length - 1 - batchResult.pdfCount, pdfCount: batchResult.pdfCount, count: batchResult.missing.length }) : t('yearEndArchiveExport.archivedCsvFileSInvoice2', { year, value: entries.length - 1 - batchResult.pdfCount, pdfCount: batchResult.pdfCount }));
    },
  });

  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-6">
      <div className="mb-4 flex items-center gap-3">
        <Archive aria-hidden="true" className="text-[var(--brass-text)]" size={24} />
        <h3 className="font-bold text-[var(--text)]">{t('yearEndArchiveExport.everythingYear')}</h3>
      </div>
      <p className="mb-3 text-sm text-[var(--muted)]">
        {t('yearEndArchiveExport.oneZipYearEndHand')}
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <label htmlFor="year-archive-year" className="block text-xs font-semibold text-[var(--text)]">{t('yearEndArchiveExport.year')}</label>
          <input id="year-archive-year" type="number" min={1900} max={2200} step={1} value={year}
            onChange={event => { setYear(Number(event.target.value)); setPlan(null); }}
            className="input-field h-11 w-28 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 text-sm text-[var(--text)]" />
        </div>
        <button type="button" onClick={() => void previewExport.start()} disabled={!allowed || busy} aria-busy={busy || undefined}
          className="btn-tonal flex items-center justify-center gap-2 text-sm font-semibold text-[var(--text)] disabled:opacity-40">
          <FileSpreadsheet size={16} aria-hidden="true" /> {busy ? t('yearEndArchiveExport.preparing') : t('yearEndArchiveExport.showWhatWillBe')}
        {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
        <button type="button" onClick={() => void download()} disabled={!allowed || busy || !plan} aria-busy={busy || undefined}
          className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--brass)] px-4 py-2 text-sm font-semibold text-[var(--on-brass)] hover:bg-[var(--brass)] disabled:opacity-40">
          <Download size={16} aria-hidden="true" /> {busy ? t('yearEndArchiveExport.preparing') : t('yearEndArchiveExport.downloadEverything', { year })}
        {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
        {busy && (
          <button type="button" onClick={cancel}
            className="btn-tonal flex items-center justify-center text-sm font-semibold text-[var(--text)]">
            {t('backupExportSettings.cancel')}
          </button>
        )}
      </div>

      {error && <p role="alert" className="mb-3 text-xs text-[var(--neg)]">{error}</p>}
      {progress && <p role="status" className="mb-3 text-xs text-[var(--muted)]">{progress}</p>}

      {plan && (
        <div className="space-y-2" aria-live="polite">
          <h4 className="text-xs font-bold text-[var(--text)]">{plan.files.length === 1 ? t('yearEndArchiveExport.1FilePlanned', { year: plan.year }) : t('yearEndArchiveExport.filesPlanned', { count: plan.files.length, year: plan.year })}</h4>
          <ul className="max-h-56 space-y-0.5 overflow-auto text-xs text-[var(--muted)]" role="region" aria-label={t('yearEndArchiveExport.everythingYear')} tabIndex={0}>
            {plan.files.map(file => (
              <li key={file.path} className="font-mono">
                {file.path}
                {file.kind === 'csv' && typeof file.rows === 'number' && <> {file.rows === 1 ? t('yearEndArchiveExport.1Row') : t('yearEndArchiveExport.rows', { rows: file.rows })}</>}
                {file.kind === 'pdf' && <> {t('yearEndArchiveExport.invoicePdf')}</>}
              </li>
            ))}
          </ul>
          {Object.keys(plan.manifest.undatedRecords as Record<string, number>).length > 0 && (
            <p className="text-xs text-[var(--neg)]">
              {t('yearEndArchiveExport.someRecordsCarryNoUsable', { entries: Object.entries(plan.manifest.undatedRecords as Record<string, number>).map(([key, count]) => `${count} ${key}`).join(', ') })}
            </p>
          )}
          <p className="text-xs text-[var(--muted)]">
            {t('yearEndArchiveExport.customersVendorsItemsAccountsWritten')}
          </p>
        </div>
      )}

      {!allowed && <p className="mt-2 text-xs text-[var(--muted)]">{t('iifListExport.workspaceOwnerSignRequired')}</p>}
    </div>
  );
}
