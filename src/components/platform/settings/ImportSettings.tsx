import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { commonWords } from '../../../locales/areas/common';

import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AlertCircle, CheckCircle2, Download, FileUp, History, Loader2, Undo2, Upload } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { cn, formatCurrency, getLocalDateISO } from '../../../lib/utils';
import {
  IMPORT_DEFINITIONS, IMPORT_KINDS, MAX_IMPORT_ROWS, applyMapping, guessMapping, openingStockCents, prepareImport,
} from '../../../lib/recordImport';
import type { FieldMapping, ImportIssue, ImportKind } from '../../../lib/recordImport';
import { importPreviewRows } from '../../../lib/importPreview';
import { type ContactFileRead, contactImportDuplicates } from '../../../lib/contactFileImport';
import type { IifReadResult } from '../../../lib/iifImport';
import type { ReviewContact } from '../../../lib/contactDuplicateReview';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useDataNeedsStore } from '../../../stores/useDataNeedsStore';
import { isCollectionCapped } from '../../../lib/ledgerCollections';
import { reconcileImportCounts } from '../../../lib/importCountReconciliation';
import { ImportRun, importChunks, chunkIssues, type ImportChunk } from '../../../lib/importChunks';
import { contentKey } from '../../../lib/migrationImport';
import ImportDuplicateChoices from './ImportDuplicateChoices';
import { duplicatesToSend, importDoneMessage, undoDoneMessage, type DuplicateChoice, type ImportMatch } from '../../../lib/importDuplicateChoices';
import { KIND_HELP, type ImportResult } from './importSettingsParts';
import ImportCountsSummary from './ImportCountsSummary';
import { cleanupContactImportRows } from '../../../lib/contactImportCleanup';
import { MigrationTrialBalanceProof } from './MigrationTrialBalanceProof';
import ContactImportQualityReview from './ContactImportQualityReview';
import XeroDocumentsImport from './XeroDocumentsImport';
import QuickBooksImport from '../../../areas/platform/ui/QuickBooksImport';
import EarlierEntriesCard from '../../../areas/accounting/ui/EarlierEntriesCard';
import ImportIifPanel from './ImportIifPanel';
import { inBackground } from '../../../lib/inBackground';

import { BRAND_NAME } from '../../../config/brand';
import { RowTable } from '../../ui/RowTable';
import {
  loadRecentImports, downloadSample, readImportFile, normalizeSourceTable, post,
  type RecentImport, type CsvSource,
} from '../../../lib/importFileReader';
import { fillNodes } from '../../../locales/fillNodes';
import { useArea } from '../../../locales/useArea';
import { andList } from '../../../locales/andList';
import { settingsImportWords } from '../../../locales/areas/settings-import';

/**
 * Settings → Import data (K-01): customers, vendors, items or accounts from a CSV or Excel file.
 * The file is read in the browser, columns are matched by header name (changeable), every row is
 * checked with the same rules the server uses (src/lib/recordImport.ts), and the server saves
 * all rows at once or none. Recent imports can be undone.
 */

export default function ImportSettings() {
  const t = useArea(settingsImportWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const userId = useAuthStore(s => s.user?.uid);
  const role = useCurrentRole();
  if (role === 'viewer') {
    return (
      <div className="ledger-card p-8 bg-[var(--surface)] border border-[var(--line)] rounded-2xl text-sm text-[var(--muted)]">
        {t('importSettings.importingDataNeedsBookkeeperAccountant')}
      </div>
    );
  }
  return <WorkspaceImportSettings key={JSON.stringify([userId, workspaceId])} workspaceId={workspaceId} userId={userId} canImportAccounts={role === 'owner' || role === 'accountant'} />;
}

function WorkspaceImportSettings({ workspaceId, userId, canImportAccounts }: { workspaceId: string; userId?: string; canImportAccounts: boolean }) {
  const t = useArea(settingsImportWords);
  const [kind, setKind] = useState<ImportKind>('customers');
  const [source, setSource] = useState<CsvSource>('generic');
  const [fileName, setFileName] = useState('');
  const [rawTable, setRawTable] = useState<string[][]>([]);
  const [iif, setIif] = useState<IifReadResult | null>(null);
  // A-182: an address-book file (vCard / Google Contacts CSV) already converted to import columns.
  const [contactFile, setContactFile] = useState<ContactFileRead | null>(null);
  const table = useMemo(
    () => (iif ? iif.tables[kind] : contactFile ? contactFile.table : normalizeSourceTable(source, kind, rawTable)),
    [iif, kind, source, rawTable, contactFile],
  );
  const [mapping, setMapping] = useState<FieldMapping>({});
  const [phoneCountry, setPhoneCountry] = useState('');
  const [acceptEmailSuggestions, setAcceptEmailSuggestions] = useState(false);
  const [acceptPhoneSuggestions, setAcceptPhoneSuggestions] = useState(false);
  const [openingDate, setOpeningDate] = useState(() => getLocalDateISO());
  const [busy, setBusy] = useState(false);
  const [busyAction, setBusyAction] = useState<'check' | 'import' | 'undo' | null>(null);
  const [readingFile, setReadingFile] = useState<string | null>(null);
  const [fileError, setFileError] = useState('');
  const [check, setCheck] = useState<ImportResult | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [matches, setMatches] = useState<ImportMatch[] | null>(null); // J-3: kept when a request is refused, to change a choice
  const [duplicateChoices, setDuplicateChoices] = useState<Record<number, DuplicateChoice>>({});
  const clearDuplicates = () => { setDuplicateChoices({}); setMatches(null); };
  const [importCountSnapshot, setImportCountSnapshot] = useState<{ sourceRows: number; preparedRows: number } | null>(null);
  const [serverIssues, setServerIssues] = useState<ImportIssue[]>([]);
  const [recent, setRecent] = useState<RecentImport[]>([]);
  const [recentVersion, setRecentVersion] = useState(0);
  // Q6: chunk indexes the server has already saved for THIS file — a retry sends only the others.
  const importRun = useRef(new ImportRun());
  const committedChunks = useRef<Set<number> | null>(null);
  const active = useRef(true);
  const readVersion = useRef(0);
  const pendingAction = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; pendingAction.current?.abort(); };
  }, []);
  const isCurrent = () => {
    const auth = useAuthStore.getState();
    return active.current && (auth.currentWorkspaceId || '') === workspaceId && auth.user?.uid === userId;
  };

  const definition = IMPORT_DEFINITIONS[kind];
  const columns = useMemo(() => (table[0] || []).map((name, position) => ({ name, position })), [table]);
  // Only a generic CSV can be our quoted CSV export. Never remove literal Excel or address-book text.
  const csvGuarded = !iif && !contactFile && source === 'generic' && !fileName.toLowerCase().endsWith('.xlsx');
  const mappedRows = useMemo(() => applyMapping(kind, table.slice(1), mapping, { csvGuarded }), [kind, table, mapping, csvGuarded]);
  const contactCleanup = useMemo(() => cleanupContactImportRows(kind, mappedRows, phoneCountry, {
    acceptEmailSuggestions,
    acceptPhoneSuggestions,
  }), [kind, mappedRows, phoneCountry, acceptEmailSuggestions, acceptPhoneSuggestions]);
  const rows = contactCleanup.rows;
  const bookCurrency = useBookCurrency();
  const prepared = useMemo(() => prepareImport(kind, rows, 2, bookCurrency), [kind, rows, bookCurrency]);
  const stockCents = kind === 'items' ? openingStockCents(prepared.records) : 0;
  const issues = serverIssues.length > 0 ? serverIssues : prepared.errors;
  // Q6: a file larger than the request limit is imported as sequential chunks of at most
  // MAX_IMPORT_ROWS rows — every row is covered, in order, and every issue is reported per row.
  const chunks = useMemo(() => importChunks(rows, 2, MAX_IMPORT_ROWS), [rows]);
  const batched = chunks.length > 1;
  const countProof = result && importCountSnapshot ? reconcileImportCounts({
    ...importCountSnapshot, created: result.created, skipped: result.skipped.length, updated: result.updated ?? 0,
  }) : null;
  const previewRows = useMemo(() => importPreviewRows(prepared.records, issues), [prepared, issues]);
  // J-2: a refused row is explained once, in the preview. This list carries the rest of the file, so a
  // problem after the first 20 rows is still reported (up to 200 of them, as before).
  const issuesAfterPreview = useMemo(() => {
    const shown = new Set(previewRows.map(row => row.row));
    return issues.filter(issue => !shown.has(issue.row));
  }, [issues, previewRows]);
  const ready = table.length > 1 && prepared.errors.length === 0 && prepared.records.length > 0
    && (kind !== 'accounts' || canImportAccounts);

  // A-182: pre-import duplicate check against the records already in this workspace.
  const { loading: customersLoading } = useLedgerCollections('customers');
  const { loading: vendorsLoading } = useLedgerCollections('vendors');
  const contactsLoading = kind === 'customers' ? customersLoading : vendorsLoading;
  const failedContacts = useDataNeedsStore(s => s.failed);
  const truncatedContacts = useLedgerStore(s => s.truncatedCollections);
  const contactKey = kind === 'customers' || kind === 'vendors' ? kind : null;
  const contactsIncomplete = contactKey !== null && (Boolean(failedContacts[contactKey]) || isCollectionCapped(truncatedContacts, contactKey));
  const storeCustomers = useLedgerStore(s => s.customers);
  const storeVendors = useLedgerStore(s => s.vendors);
  const duplicateCheck = useMemo(() => {
    if ((kind !== 'customers' && kind !== 'vendors') || prepared.records.length === 0) return null;
    const sourceList = kind === 'customers' ? storeCustomers : storeVendors;
    const existing: ReviewContact[] = sourceList
      .filter(c => !workspaceId || (c as { workspaceId?: string }).workspaceId === workspaceId || !(c as { workspaceId?: string }).workspaceId)
      .map(c => ({
        id: c.id,
        kind: kind === 'customers' ? 'customer' : 'vendor',
        name: c.name ?? '',
        email: (c as { email?: string }).email,
        phone: (c as { phone?: string }).phone,
        taxId: (c as { taxId?: string }).taxId,
      }));
    const incoming = prepared.records.map(r => ({
      row: r.row,
      name: String(r.data.name ?? ''),
      email: r.data.email != null ? String(r.data.email) : undefined,
      phone: r.data.phone != null ? String(r.data.phone) : undefined,
      taxId: r.data.taxId != null ? String(r.data.taxId) : undefined,
    }));
    return contactImportDuplicates(kind, incoming, existing);
  }, [kind, prepared, storeCustomers, storeVendors, workspaceId]);

  useEffect(() => {
    let cancelled = false;
    inBackground(loadRecentImports(workspaceId).then(list => { if (!cancelled) setRecent(list); }));
    return () => { cancelled = true; };
  }, [workspaceId, recentVersion]);
  const loadRecent = () => setRecentVersion(v => v + 1);

  const resetResults = () => {
    setCheck(null);
    setResult(null);
    setImportCountSnapshot(null);
    setServerIssues([]); clearDuplicates();
    committedChunks.current = null;
  };

  const resetContactCleanupAcceptance = () => {
    setAcceptEmailSuggestions(false);
    setAcceptPhoneSuggestions(false);
  };

  const clearFile = () => {
    setFileName('');
    setRawTable([]);
    setIif(null);
    setContactFile(null);
    setMapping({});
  };

  const chooseKind = (next: ImportKind) => {
    // A-182: an address book only ever becomes customers or vendors — say so instead of going blank.
    if (contactFile && next !== 'customers' && next !== 'vendors') {
      toast.error(t('importSettings.addressBookFileImportsAs'));
      return;
    }
    setKind(next);
    resetContactCleanupAcceptance();
    const preview = iif ? iif.tables[next] : contactFile ? contactFile.table : normalizeSourceTable(source, next, rawTable);
    setMapping(preview.length ? guessMapping(next, preview[0]) : {});
    resetResults();
  };

  const onFile = async (file: File | undefined) => {
    if (!file || pendingAction.current || !isCurrent()) return;
    const version = ++readVersion.current;
    importRun.current = new ImportRun();
    const isCurrentRead = () => isCurrent() && readVersion.current === version;
    clearFile();
    resetResults();
    resetContactCleanupAcceptance();
    setPhoneCountry('');
    setFileError('');
    setReadingFile(file.name);
    try {
      const upload = await readImportFile(file, kind, bookCurrency);
      if (!isCurrentRead()) return;
      if (upload.type === 'iif') {
        const rowsForKind = upload.iif.tables[kind];
        setIif(upload.iif);
        setSource('iif');
        setMapping(rowsForKind.length ? guessMapping(kind, rowsForKind[0]) : {});
        if (!upload.iif.counts[kind]) toast.error(t('importSettings.iifHasNoSectionChoose', { label: definition.label.toLowerCase() }));
      } else {
        const nextSource = source === 'iif' ? 'generic' : source;
        const converted = upload.contacts?.table ?? normalizeSourceTable(nextSource, kind, upload.cells);
        setSource(nextSource);
        setRawTable(upload.cells);
        setContactFile(upload.contacts);
        setMapping(converted.length ? guessMapping(kind, converted[0]) : {});
        if (upload.contacts && converted.length < 2) toast.error(upload.contacts.problems[0] ?? t('importSettings.noContactsCouldBeRead'));
      }
      setFileName(file.name);
    } catch (err) {
      if (isCurrentRead()) setFileError(t('importSettings.couldNotBeRead', { name: file.name, reason: err instanceof Error ? err.message : String(err) }));
    } finally {
      if (isCurrentRead()) setReadingFile(null);
    }
  };

  const runPending = async (what: 'check' | 'import' | 'undo', action: (signal: AbortSignal) => Promise<void>) => {
    if (pendingAction.current || readingFile || !isCurrent()) return;
    const controller = new AbortController();
    pendingAction.current = controller;
    setBusy(true); setBusyAction(what);
    try {
      await action(controller.signal);
    } finally { pendingAction.current = null; if (isCurrent()) { setBusy(false); setBusyAction(null); } }
  };

  const duplicatesForChunk = (chunk: ImportChunk<unknown>) => {
    const duplicates = duplicatesToSend(kind, duplicateChoices);
    if (!duplicates) return undefined;
    const local: Record<string, DuplicateChoice> = {};
    for (const [fileRow, choice] of Object.entries(duplicates)) {
      const fileRowNum = Number(fileRow);
      if (fileRowNum >= chunk.firstRowNumber && fileRowNum < chunk.firstRowNumber + chunk.rows.length) {
        local[String(fileRowNum - chunk.firstRowNumber + 2)] = choice;
      }
    }
    return Object.keys(local).length ? local : undefined;
  };

  // One chunk is one ordinary validated request, in file order. The refusal is reported with the
  // chunk's rows' problems; the caller keeps the rest of the file importing. This helper only exists
  // so the loop carries no write of its own — the per-chunk refusal is handled here, in one place.
  const deliverChunk = async (chunk: ImportChunk<unknown>, dryRun: boolean, signal: AbortSignal) => {
    const duplicates = duplicatesForChunk(chunk);
    const body = { kind, rows: chunk.rows, dryRun, ...(stockCents > 0 ? { openingDate } : {}), ...(duplicates ? { duplicates } : {}) };
    // A retry of a chunk replays and never re-creates. A check writes nothing and has no key: with the import's key,
    // the import after it would be refused as another request. A file chosen again, or a chunk that was undone, is new.
    const run = importRun.current;
    const headers: Record<string, string> = dryRun ? {} : { 'Idempotency-Key': `import_${await contentKey([workspaceId, kind, chunk.index, chunk.rows, duplicates, stockCents > 0 ? openingDate : null, ...run.identity(kind, chunk.index)])}` };
    try {
      const res = await post<ImportResult>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/import-records`, body, signal, headers);
      if (!dryRun && res.batchId) run.saved(res.batchId, kind, chunk.index);
      return { chunk, res, issues: [] as ImportIssue[], message: '' };
    } catch (err) {
      const issuesFromServer = (err as { issues?: ImportIssue[] }).issues;
      return { chunk, res: null, issues: issuesFromServer ?? [], message: err instanceof Error ? err.message : '' };
    }
  };

  const send = (dryRun: boolean) => ready && runPending(dryRun ? 'check' : 'import', async signal => {
    setCheck(null);
    setServerIssues([]);
    try {
      // One request per chunk, in file order; a refused chunk is reported per row and the rest still imports.
      // A chunk already saved for this file is not sent again — a half-finished import never re-creates its rows.
      const committed = committedChunks.current;
      const toSend = chunks.map((chunk, index) => ({ chunk, index })).filter(({ index }) => dryRun || !(committed?.has(index)));
      const chunkOutcomes: Array<{ chunk: ImportChunk<unknown>; res: ImportResult | null; issues: ImportIssue[]; message: string }> = [];
      for (const { chunk, index } of toSend) {
        if (!isCurrent()) return;
        const outcome = await deliverChunk(chunk, dryRun, signal);
        chunkOutcomes.push(outcome);
        if (!dryRun && outcome.res) {
          const next = committed ?? new Set<number>();
          next.add(index);
          committedChunks.current = next;
        }
      }
      if (!isCurrent()) return;

      // file row numbers, not chunk row numbers, for every refused row
      const issues = chunkOutcomes.flatMap(outcome => outcome.res ? [] : chunkIssues(outcome.issues, outcome.chunk));
      const created = chunkOutcomes.reduce((sum, outcome) => sum + (outcome.res?.created ?? 0), 0);
      const updated = chunkOutcomes.reduce((sum, outcome) => sum + (outcome.res?.updated ?? 0), 0);
      const skipped = chunkOutcomes.flatMap(outcome => chunkIssues(outcome.res?.skipped ?? [], outcome.chunk));
      const openingStock = chunkOutcomes.reduce((sum, outcome) => sum + (outcome.res?.openingStockCents ?? 0), 0);
      const batchIds = chunkOutcomes.map(outcome => outcome.res?.batchId).filter((id): id is string => Boolean(id));
      // matches carry chunk-local rows; re-base them to the file's row numbers before rendering
      const matchesValue = chunkOutcomes.flatMap(outcome => chunkIssues(outcome.res?.matches ?? [], outcome.chunk));
      const result: ImportResult = { created, updated, skipped, batchId: batchIds.length === 1 ? batchIds[0] : null, batchIds: batchIds.length > 1 ? batchIds : undefined, openingStockCents: openingStock, dryRun, errors: issues, matches: matchesValue };

      if (dryRun) {
        setCheck(result);
        setMatches(matchesValue.length > 0 ? matchesValue : null);
        // A refused check must say so — a dry run that is refused reads as "0 new" otherwise.
        const refusedCount = chunkOutcomes.filter(outcome => !outcome.res).length;
        if (refusedCount > 0) {
          setServerIssues(issues);
          const firstMessage = chunkOutcomes.find(o => !o.res)?.message;
          toast.error(refusedCount === chunkOutcomes.length ? (firstMessage || t('importSettings.checkWasRefusedRowS', { count: issues.length })) : t('importSettings.batchEsRefusedRowS', { refusedCount, count: chunkOutcomes.length, count2: issues.length }));
        }
        return;
      }
      // The duplicate review (and its choices) stays on screen after a refusal, so the rows can
      // be changed and the import retried; only a fully successful import clears it.
      const refusedCount = chunkOutcomes.filter(outcome => !outcome.res).length;
      if (refusedCount > 0) {
        // partial success still reports what was imported; every refusal keeps its rows listed
        if (created > 0) {
          setResult(result);
          setImportCountSnapshot({ sourceRows: rows.length, preparedRows: prepared.records.length });
        }
        setServerIssues(issues);
        const firstMessage = chunkOutcomes.find(o => !o.res)?.message;
        toast.error(refusedCount === chunkOutcomes.length ? (firstMessage || t('importSettings.importWasRefusedRowS', { count: issues.length })) : t('importSettings.batchEsRefusedRowS', { refusedCount, count: chunkOutcomes.length, count2: issues.length }));
        loadRecent();
        return;
      }
      setResult(result);
      setImportCountSnapshot({ sourceRows: rows.length, preparedRows: prepared.records.length });
      // In an IIF only the chosen section was submitted; the others are still available.
      if (iif) setIif({ ...iif, tables: { ...iif.tables, [kind]: [] } });
      else clearFile();
      clearDuplicates();
      toast.success(importDoneMessage(result, definition.label.toLowerCase()));
      loadRecent();
    } catch (err) {
      if (!isCurrent()) return;
      const issuesFromServer = (err as { issues?: ImportIssue[] }).issues;
      if (issuesFromServer) setServerIssues(issuesFromServer);
      toast.error(err instanceof Error ? err.message : t('importSettings.importFailed'));
    }
  });

  const undo = (batchId: string) => runPending('undo', async signal => {
    try {
      const res = await post<{ removed: number; kept: string[]; restored?: number; changedSince?: string[] }>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/import-records/${encodeURIComponent(batchId)}/undo`, {}, signal);
      if (!isCurrent()) return;
      toast.success(undoDoneMessage(res));
      if (result?.batchId === batchId) setResult(null);
      // a part of the file still open here: Import sends it again, as new work
      const undone = importRun.current.undone(batchId);
      if (undone?.kind === kind) committedChunks.current?.delete(undone.index);
      loadRecent();
    } catch (err) {
      if (!isCurrent()) return;
      toast.error(err instanceof Error ? err.message : t('importSettings.importCouldNotBeUndone'));
    }
  });

  return (
    <div className="space-y-8">
      <section className="ledger-card p-6 md:p-8 bg-[var(--surface)] border border-[var(--line)] shadow-sm rounded-2xl space-y-6" aria-labelledby="import-title">
        <div className="flex items-center gap-4 border-b border-[var(--line)] pb-5">
          <div className="w-12 h-12 bg-[var(--brass-soft)] border border-[var(--brass-line)] text-[var(--brass-text)] rounded-xl flex items-center justify-center">
            <Upload size={22} aria-hidden="true" />
          </div>
          <div>
            <h2 id="import-title" className="text-xl font-bold text-[var(--text)]">{t('importSettings.importData')}</h2>
            <p className="text-xs text-[var(--muted)]">{t('importSettings.bringCustomersVendorsItemsYour')}</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-3 items-end">
          <label className="text-xs font-bold flex flex-col gap-1">{t('importSettings.csvSource')}
            <select aria-label={t('importSettings.csvSource')} value={source} disabled={busy || readingFile !== null} onChange={e => {
              const next: CsvSource = (['freshbooks', 'quickbooks', 'iif', 'xero', 'wave', 'zoho', 'sage', 'odoo'] as const).includes(e.target.value as never)
                ? e.target.value as CsvSource : 'generic';
              if (next !== 'iif') setIif(null);
              setContactFile(null);
              setPhoneCountry('');
              resetContactCleanupAcceptance();
              setSource(next);
              const converted = normalizeSourceTable(next, kind, rawTable);
              setMapping(converted.length ? guessMapping(kind, converted[0]) : {});
              resetResults();
            }} className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-sm">
              <option value="generic">{t('importSettings.standardSpreadsheetCsvTemplate')}</option><option value="freshbooks">{t('importSettings.freshbooksCsv')}</option><option value="quickbooks">{t('importSettings.quickbooksOnlineCsv')}</option><option value="iif">{t('importSettings.quickbooksDesktopIif')}</option><option value="xero">{t('importSettings.xeroCsvChartContacts')}</option><option value="wave">{t('importSettings.waveCustomersCsv')}</option><option value="zoho">{t('importSettings.zohoBooksCsv')}</option><option value="sage">{t('importSettings.sage50Csv')}</option><option value="odoo">{t('importSettings.odooCsvExport')}</option>
            </select>
          </label>
          {source === 'freshbooks' && <p className="text-xs text-[var(--muted)]">{t('importSettings.chooseFreshbooksClientsVendorsItems')} <a className="underline" href="https://support.freshbooks.com/hc/en-us/articles/360032628152-How-do-I-export-my-data" target="_blank" rel="noopener noreferrer">{t('importSettings.exportInstructions')}</a>.</p>}
          {source === 'iif' && <p className="text-xs text-[var(--muted)]">{fillNodes(t('importSettings.chooseFileQuickbooksDesktopWrites'), { iif: <strong>{t('iifListExport.iif')}</strong> })}</p>}
          {source === 'quickbooks' && <p className="text-xs text-[var(--muted)]">{t('importSettings.chooseQuickbooksOnlineAccountList')} <a className="underline" href="https://quickbooks.intuit.com/learn-support/en-us/help-article/list-management/export-reports-lists-data-quickbooks-online/L1xleDrLp_US_en_US" target="_blank" rel="noopener noreferrer">{t('importSettings.qboExportInstructions')}</a>.</p>}
          {source === 'xero' &&<p className="text-xs text-[var(--muted)]">{fillNodes(t('importSettings.chooseXeroAccountingChartAccounts'), { chartAccountsExport: <strong>{t('importSettings.chartAccountsExport')}</strong>, contacts: <strong>{t('importSettings.contacts')}</strong> })} <a className="underline" href="https://central.xero.com/0/article/Export-or-print-your-chart-of-accounts" target="_blank" rel="noopener noreferrer">{t('importSettings.xeroCentralExportSteps')}</a>.</p>}
          {source === 'wave' && <p className="text-xs text-[var(--muted)]">{t('importSettings.chooseCustomersCsvWaveExports')} <a className="underline" href="https://support.waveapps.com/hc/en-us/articles/208623076-Import-a-customer-list" target="_blank" rel="noopener noreferrer">{t('importSettings.wavesCustomerCsvColumns')}</a>.</p>}
          {source === 'zoho' && <p className="text-xs text-[var(--muted)]">{t('importSettings.chooseZohoBooksExportCustomers')} <a className="underline" href="https://www.zoho.com/us/books/help/import-export/export.html" target="_blank" rel="noopener noreferrer">{t('importSettings.zohoExportSteps')}</a>.</p>}
          {source === 'odoo' && <p className="text-xs text-[var(--muted)]">{t('importSettings.chooseOdooListExportContacts', { product: BRAND_NAME })} <a className="underline" href="https://www.odoo.com/documentation/17.0/applications/essentials/export_import_data.html" target="_blank" rel="noopener noreferrer">{t('importSettings.odooExportSteps')}</a>.</p>}
          {source === 'sage' && <p className="text-xs text-[var(--muted)]">{t('importSettings.chooseSage50UsExport', { product: BRAND_NAME })} <a className="underline" href="https://help-sage50.na.sage.com/en-us/2023/Content/Importing_Exporting/Import_Export_Fields/IEFIELDS_Chart_of_Accounts.htm" target="_blank" rel="noopener noreferrer">{t('importSettings.sage50ExportFieldLists')}</a>.</p>}

          {contactFile && (
            <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-1" role="status">
              <p className="text-xs text-[var(--text)]">
                {contactFile.table.length === 2 ? fillNodes(t('importSettings.addressBookReadContactExtra'), { count: <strong>{contactFile.table.length - 1}</strong> }) : fillNodes(t('importSettings.addressBookReadContactsExtra'), { count: <strong>{contactFile.table.length - 1}</strong> })}
              </p>
              {contactFile.problems.length > 0 && (
                <ul className="text-xs text-[var(--neg)] space-y-0.5" aria-label={t('importSettings.contactsWereNotImported')}>
                  {contactFile.problems.map(problem => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {iif && <ImportIifPanel iif={iif} kind={kind} table={table} workspaceId={workspaceId} userId={userId} />}
        </div>
        <fieldset className="space-y-3" disabled={busy || readingFile !== null}>
          <legend className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{t('importSettings.1WhatYouImporting')}</legend>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {IMPORT_KINDS.map(k => {
              const disabled = k === 'accounts' && !canImportAccounts;
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kind === k}
                  disabled={disabled}
                  title={disabled ? t('importSettings.onlyOwnersAccountantsCanChange') : undefined}
                  onClick={() => chooseKind(k)}
                  className="option-state text-start p-4 rounded-xl border border-[var(--line)] bg-[var(--panel)] hover:border-[var(--brass-line)] transition-colors disabled:opacity-50"
                >
                  <span className="block font-bold text-sm text-[var(--text)]">{IMPORT_DEFINITIONS[k].label}</span>
                  <span className="block text-xs text-[var(--muted)] mt-1">{KIND_HELP[k]}</span>
                </button>
              );
            })}
          </div>
          <button type="button" onClick={() => downloadSample(kind)} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--brass-text)] link-affordance">
            <Download size={14} aria-hidden="true" /> {t('importSettings.downloadEmptyTemplate', { label: definition.label.toLowerCase() })}
          </button>
        </fieldset>

        <div className="space-y-2">
          <label htmlFor="import-file" className="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block">{t('importSettings.2ChooseFile')}</label>
          <div className="flex items-center gap-3 flex-wrap">
            <input
              id="import-file"
              type="file"
              disabled={busy}
              accept=".csv,.txt,.xlsx,.iif,.qbi,.vcf,text/csv,text/vcard"
              onChange={e => { void onFile(e.target.files?.[0]); e.target.value = ''; }}
              className="text-sm text-[var(--text)] file:mr-3 file:px-3 file:py-2 file:rounded-lg file:border file:border-[var(--line)] file:bg-[var(--panel)] file:text-[var(--text)]"
            />
            {fileName && (
              <span className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)]">
                <FileUp size={14} aria-hidden="true" /> {t(table.length === 2 ? 'importSettings.row' : 'importSettings.rows', { fileName, max: Math.max(0, table.length - 1) })}
              </span>
            )}
          </div>
          {readingFile && <p role="status" className="text-xs text-[var(--muted)]">{t('importSettings.reading', { readingFile })}</p>}
          {fileError && <p role="alert" className="text-xs text-[var(--neg)]">{fileError} {t('importSettings.chooseFileTryAgain')}</p>}
          <p className="text-xs text-[var(--muted)]">{t('importSettings.firstRowMustBeColumn', { maxImportRows: MAX_IMPORT_ROWS })}</p>
        </div>

        {table.length > 1 && (
          <fieldset className="space-y-3" disabled={busy}>
            <legend className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{t('importSettings.3MatchColumns')}</legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {definition.fields.map(field => (
                <div key={field.key} className="space-y-1">
                  <label htmlFor={`map-${field.key}`} className="text-xs font-semibold text-[var(--text)]">
                    {field.label}{field.required ? ' *' : ''}
                  </label>
                  <select
                    id={`map-${field.key}`}
                    value={mapping[field.key] ?? -1}
                    onChange={e => {
                      setMapping({ ...mapping, [field.key]: Number(e.target.value) });
                      resetContactCleanupAcceptance();
                      resetResults();
                    }}
                    className="input-field w-full px-3 py-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]"
                  >
                    <option value={-1}>{t('importSettings.notFile')}</option>
                    {columns.map(c => <option key={c.position} value={c.position}>{c.name || t('importSettings.column', { position: c.position + 1 })}</option>)}
                  </select>
                </div>
              ))}
            </div>
          </fieldset>
        )}

        {table.length > 1 && (
          <div className="space-y-4" aria-live="polite">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{t('importSettings.4CheckImport')}</h3>
            <p className="text-sm text-[var(--text)]">
              {fillNodes(
                issues.length > 0
                  ? t(prepared.records.length === 1 ? 'importSettings.rowsReadyProblemsOne' : 'importSettings.rowsReadyProblemsMany')
                  : t(prepared.records.length === 1 ? 'importSettings.rowsReadyCleanOne' : 'importSettings.rowsReadyCleanMany'),
                { count: <strong>{prepared.records.length}</strong>, problems: <strong className="text-[var(--neg)]">{new Set(issues.map(i => i.row)).size}</strong> },
              )}
              {batched && <span className="text-[var(--muted)]"> {t('importSettings.fileHasMoreThanRows', { maxImportRows: MAX_IMPORT_ROWS, count: chunks.length })}</span>}
            </p>

            {(kind === 'customers' || kind === 'vendors') && prepared.records.length > 0 && (
              <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2">
                <h4 className="text-xs font-bold text-[var(--text)]">{t('importSettings.duplicateCheck')}</h4>
                {contactsIncomplete && <p role="alert" className="text-xs text-[var(--neg)]">{t('importSettings.existingContactListIncompleteFailed')}</p>}
                {contactsLoading || !duplicateCheck ? (
                  <p className="text-xs text-[var(--muted)]">{kind === 'customers' ? t('importSettings.stillLoadingYourExistingCustomers') : t('importSettings.stillLoadingYourExistingVendors')}</p>
                ) : (
                  <>
                    {duplicateCheck.incomplete && <p role="alert" className="text-xs text-[var(--neg)]">{t('importSettings.somePotentialMatchesWereOmitted')}</p>}
                    {duplicateCheck.willSkipTotal === 0 && duplicateCheck.possibleTotal === 0 && !contactsIncomplete && !duplicateCheck.incomplete && (
                      <p className="text-xs text-[var(--muted)]">{t(kind === 'customers' ? 'importSettings.noMatchesCustomers' : 'importSettings.noMatchesVendors')}</p>
                    )}
                    {duplicateCheck.willSkipTotal > 0 && (
                      <>
                        <p className="text-xs text-[var(--text)]">{fillNodes(
                          kind === 'customers'
                            ? t(duplicateCheck.willSkipTotal === 1 ? 'importSettings.sameNameCustomerOne' : 'importSettings.sameNameCustomerMany')
                            : t(duplicateCheck.willSkipTotal === 1 ? 'importSettings.sameNameVendorOne' : 'importSettings.sameNameVendorMany'),
                          { count: <strong>{duplicateCheck.willSkipTotal}</strong> },
                        )}</p>
                        <ul className="text-xs text-[var(--muted)] space-y-0.5" aria-label={t('importSettings.rowsWillBeSkippedAs')}>
                          {duplicateCheck.willSkip.map(d => (
                            <li key={`skip-${d.row}`}>{t('importSettings.rowMatches', { row: d.row, name: d.name, existingName: d.existingName })}</li>
                          ))}
                        </ul>
                      </>
                    )}
                    {duplicateCheck.possibleTotal > 0 && (
                      <>
                        <p className="text-xs text-[var(--text)]">{fillNodes(
                          kind === 'customers'
                            ? t(duplicateCheck.possibleTotal === 1 ? 'importSettings.potentialCustomerOne' : 'importSettings.potentialCustomerMany')
                            : t(duplicateCheck.possibleTotal === 1 ? 'importSettings.potentialVendorOne' : 'importSettings.potentialVendorMany'),
                          { count: <strong>{duplicateCheck.possibleTotal}</strong> },
                        )}</p>
                        <ul className="text-xs text-[var(--muted)] space-y-0.5" aria-label={t('importSettings.rowsLookLikeExistingContacts')}>
                          {duplicateCheck.possible.map(d => (
                            <li key={`possible-${d.row}:${d.existingId}`}>{t('importSettings.rowLooksLikeSame', { row: d.row, name: d.name, existingName: d.existingName, signals: andList(d.signals.map(s => (s === 'tax-id' ? t('importSettings.taxId') : s === 'email' ? t('importSettings.emailAddress') : t('importSettings.phoneNumber')))) })}</li>
                          ))}
                        </ul>
                      </>
                    )}
                  </>
                )}
              </div>
            )}

            {(kind === 'customers' || kind === 'vendors') && (
              <fieldset disabled={busy} className="min-w-0">
                <ContactImportQualityReview
                  key={`${fileName}:${kind}`}
                  kind={kind}
                  sourceRows={mappedRows}
                  cleanup={contactCleanup}
                  phoneCountry={phoneCountry}
                  onPhoneCountryChange={country => {
                    setPhoneCountry(country);
                    setAcceptPhoneSuggestions(false);
                    resetResults();
                  }}
                  acceptEmailSuggestions={acceptEmailSuggestions}
                  acceptPhoneSuggestions={acceptPhoneSuggestions}
                  onAcceptEmailSuggestionsChange={accepted => { setAcceptEmailSuggestions(accepted); resetResults(); }}
                  onAcceptPhoneSuggestionsChange={accepted => { setAcceptPhoneSuggestions(accepted); resetResults(); }}
                />
              </fieldset>
            )}

            {issuesAfterPreview.length > 0 && (
              <div className="max-h-64 overflow-auto border border-[var(--line)] rounded-xl" role="region" aria-label={t('importSettings.rowsProblems')} tabIndex={0}>
                <RowTable
                  rowHeaderColumn={false}
                  rowClassName="border-t border-[var(--line)]"
                  caption={(<>{t('importSettings.rowsProblems')}</>)}
                  rows={issuesAfterPreview.slice(0, 200)}
                  rowKey={issue => `${issue.row}:${issue.field ?? ''}:${issue.message}`}
                  headRowClassName="bg-[var(--panel)] text-[var(--muted)]"
                  bodyClassName=""
                  columns={[
                    { header: t('importSettings.row2'), className: "px-3 py-1.5 font-mono", headClassName: "text-left px-3 py-2", cell: (issue) => issue.row },
                    { header: t('importSettings.problem'), className: "px-3 py-1.5 text-[var(--text)]", headClassName: "text-left px-3 py-2", cell: (issue) => (<><AlertCircle size={12} className="inline mr-1 text-[var(--neg)]" aria-hidden="true" />{issue.message}</>) },
                  ]}
                />
                {issuesAfterPreview.length > 200 && (
                  <p className="border-t border-[var(--line)] px-3 py-2 text-xs text-[var(--muted)]">
                    {t('importSettings.showingFirst200RowsProblems', { count: issuesAfterPreview.length })}
                  </p>
                )}
              </div>
            )}

            {previewRows.length > 0 && (() => {
              // J-2: only the columns the user matched, so the preview reads like the file they chose.
              const shownFields = definition.fields.filter(f => (mapping[f.key] ?? -1) >= 0);
              const refused = previewRows.filter(row => row.problems.length > 0).length;
              const skippedByRow = new Map(check?.skipped.map(issue => [issue.row, issue.message]));
              return (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold text-[var(--text)]">
                    {previewRows.length === 1 ? t('importSettings.first1RowReview') : t('importSettings.firstRowsReview', { count: previewRows.length })}
                  </h4>
                  <p className="text-xs text-[var(--muted)]">
                    {fillNodes(t('importSettings.nothingWrittenYetRowMarked'), { willBeRefused: <strong>{t('importSettings.willBeRefused')}</strong> })}
                    {refused > 0 && <> {previewRows.length > 1 ? fillNodes(t('importSettings.theseShownWillBeRefused'), { refused: <strong className="text-[var(--neg)]">{refused}</strong>, count: previewRows.length }) : fillNodes(t('importSettings.theseShownWillBeRefused2'), { refused: <strong className="text-[var(--neg)]">{refused}</strong> })}</>}
                  </p>
                  <div className="overflow-auto border border-[var(--line)] rounded-xl max-h-96" role="region" aria-label={t('importSettings.firstRowsImport')} tabIndex={0}>
                    <RowTable
caption={t('importSettings.firstRowsImport')}
captionClassName={"sr-only"}
tableClassName={"w-full text-xs"}
headRowClassName={"bg-[var(--panel)] text-[var(--muted)]"}
bodyClassName={''}
rows={previewRows}
rowKey={row => row.row}
rowHeaderColumn={false}
rowClassName={row => cn('border-t border-[var(--line)]', row.problems.length > 0 && 'bg-[var(--neg-soft,var(--panel))]')}
columns={[
{ header: t('importSettings.row2'), headClassName: "text-left px-3 py-2", className: "px-3 py-1.5 font-mono", cell: row => (row.row) },
{ over: shownFields, head: f => (f.label), headClassName: "text-left px-3 py-2", className: "px-3 py-1.5 text-[var(--text)]", cell: (row, f) => { const value = row.values[f.key];
                              const shown = f.type === 'money' && typeof value === 'number' ? formatCurrency(value, bookCurrency) : value === undefined ? '' : String(value);
return (shown); } },
{ header: t('importIifTransactions.result'), headClassName: "text-left px-3 py-2", className: "px-3 py-1.5", cell: row => (<>{row.problems.length > 0 && <span className="inline-flex items-start gap-1 text-[var(--neg)]"><AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />{t('importSettings.willBeRefused2', { problems: row.problems.join('; ') })}</span>}
                              {row.problems.length === 0 && (skippedByRow.has(row.row)
                                ? <span className="text-[var(--muted)]">{t('importSettings.skippedCheck', { get: skippedByRow.get(row.row) ?? '' })}</span>
                                : <span className="inline-flex items-center gap-1 text-[var(--pos)]"><CheckCircle2 size={12} aria-hidden="true" />{check ? t('importSettings.readyImport') : t('importIifTransactions.passedFileChecks')}</span>)}</>) }
]}
/>
                  </div>
                </div>
              );
            })()}

            {stockCents > 0 && (
              <div className="p-4 rounded-xl border border-[var(--line)] bg-[var(--panel)] space-y-2">
                <p className="text-xs text-[var(--text)]">
                  {fillNodes(t('importSettings.openingStockWorthQuantityCost'), { amount: <strong>{formatCurrency(stockCents, bookCurrency)}</strong> })}
                </p>
                <label htmlFor="opening-date" className="text-xs font-semibold text-[var(--text)] mr-2">{t('importSettings.openingStockDate')}</label>
                <input id="opening-date" type="date" value={openingDate} disabled={busy} onChange={e => { setOpeningDate(e.target.value); resetResults(); }} className="input-field px-3 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-sm text-[var(--text)]" />
              </div>
            )}

            {check && (
              <p className="text-sm text-[var(--text)]">
                {check.errors && check.errors.length > 0 ? <>{check.errors.length === 1 ? t('importSettings.checkRefused1RowRefused') : fillNodes(t('importSettings.checkRefusedRowsRefusedNo'), { count: <strong>{check.errors.length}</strong> })}</> : <>{t('importSettings.checkNewWillBeAdded', { created: check.created, label: definition.label.toLowerCase() })}{check.skipped.length > 0 && <> {t('importSettings.skippedBecauseTheyAlreadyExist', { count: check.skipped.length, skipped: check.skipped.slice(0, 3).map(s => s.message.replace(/ already exists$/, '')).join(', '), value: check.skipped.length > 3 ? '…' : '' })}</>}.</>}
              </p>
            )}

            {matches && (kind === 'customers' || kind === 'vendors') && (
              <ImportDuplicateChoices
                noun={kind === 'customers' ? 'customer' : 'vendor'}
                matches={matches}
                choices={duplicateChoices}
                disabled={busy}
                onChange={(row, choice) => setDuplicateChoices(current => ({ ...current, [row]: choice }))}
              />
            )}

            <ImportCountsSummary fileRows={rows.length} passing={prepared.records.length} errors={issues} check={check} noun={definition.label.toLowerCase()} />
            <div className="flex gap-3 flex-wrap">
              <button type="button" disabled={!ready || busy} aria-busy={busyAction === 'check' || undefined} onClick={() => send(true)} className="px-4 py-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm font-semibold text-[var(--text)] disabled:opacity-50">
                {busyAction === 'check' ? t('importSettings.checking') : t('importSettings.checkAgainstExisting', { label: definition.label.toLowerCase() })}
              {busyAction === 'check' && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
              <button type="button" disabled={!ready || busy} aria-busy={busyAction === 'import' || undefined} onClick={() => send(false)} className="px-4 py-2 rounded-lg bg-[var(--brass)] text-sm font-bold text-[var(--on-brass)] disabled:opacity-50 inline-flex items-center gap-2">
                {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                {busyAction === 'import' ? t('importSettings.importing') : t('importSettings.import', { count: prepared.records.length, label: definition.label.toLowerCase() })}
              </button>
            </div>
          </div>
        )}

        {result && (
          <section className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 space-y-3" aria-labelledby="import-count-proof-title" aria-live="polite">
            <h3 id="import-count-proof-title" className="text-sm font-bold text-[var(--text)]">{t('importSettings.importCountComparison')}</h3>
            <p className="text-xs text-[var(--muted)]">{t('importSettings.comparesSubmittedSpreadsheetRecordsServer')}</p>
            <div className="overflow-x-auto">
              <RowTable
caption={t('importSettings.sourceRecordCountsServerReported')}
captionClassName={"sr-only"}
tableClassName={"w-full text-sm"}
headRowClassName={''}
headerRowClassName={"border-b border-[var(--line)]"}
bodyClassName={"text-[var(--text)]"}
rows={([
                    [t('importSettings.sourceDataRows'), countProof?.sourceRows],
                    [t('importSettings.validatedRowsSubmitted'), countProof?.preparedRows],
                    [t('importSettings.reportedAsCreated'), countProof?.created],
                    [t('importSettings.reportedAsExistingSkipped'), countProof?.skipped],
                    [t('importSettings.reportedAsExistingUpdated'), countProof?.updated],
                    ['Submitted rows not accounted for', countProof?.unexplained],
                  ] as Array<[string, number | undefined]>)}
rowKey={([label, _value]) => label}
rowHeaderClassName={''}
rowClassName={"border-b border-[var(--line)]"}
columns={[
{ header: t('importSettings.measurement'), headClassName: "py-2 text-left", className: "py-2 text-left font-normal", cell: ([label, _value]) => (label) },
{ header: t('importSettings.count'), headClassName: "py-2 text-right", className: "py-2 text-right tabular-nums font-mono", cell: ([_label, value]) => (value === undefined ? t('importSettings.notAvailable') : value) }
]}
/>
            </div>
            <p className="text-xs font-semibold text-[var(--text)]" role="status">
              {countProof?.status === 'counts-explained' ? t('importSettings.countsExplainedServerResponseFinancial') : countProof?.status === 'review-required' ? t('importSettings.countDifferencesNeedReviewDo') : t('importSettings.importComparisonUnavailableDoNot')}
            </p>
          </section>
        )}

        {result && (result.batchId || result.created > 0 || result.batchIds?.length) && (
          <div className="p-4 rounded-xl border border-[var(--line)] bg-[var(--panel)] flex items-start justify-between gap-4 flex-wrap" role="status">
            <div className="text-sm text-[var(--text)]">
              <CheckCircle2 size={16} className="inline mr-1.5 text-[var(--pos)]" aria-hidden="true" />
              {result.batchIds ? t('importSettings.importedAcrossBatches', { created: result.created, label: definition.label.toLowerCase(), count: result.batchIds.length }) : t('importSettings.imported', { created: result.created, label: definition.label.toLowerCase() })}
              {(result.updated ?? 0) > 0 && <> {t('importSettings.updatedAlreadyThere', { updated: result.updated ?? '' })}</>}
              {result.skipped.length > 0 && <> {t('importSettings.skippedAlreadyExisted', { count: result.skipped.length })}</>}
              {result.openingStockCents > 0 && <> {t('importSettings.openingStockRecorded', { amount: formatCurrency(result.openingStockCents, bookCurrency) })}</>}
            </div>
            {result.batchId && (
              <button type="button" disabled={busy} aria-busy={busyAction === 'undo' || undefined} onClick={() => undo(String(result.batchId))} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--brass-text)] link-affordance disabled:opacity-50">
                <Undo2 size={14} aria-hidden="true" /> {busyAction === 'undo' ? t('importSettings.undoing') : t('importSettings.undoImport')}
              {busyAction === 'undo' && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
            )}
          </div>
        )}

        {result && result.errors && result.errors.length > 0 && (
          <section className="rounded-xl border border-[var(--neg-line,var(--line))] bg-[var(--panel)] p-4 space-y-2" aria-labelledby="refused-rows-title" role="alert">
            <h3 id="refused-rows-title" className="text-sm font-bold text-[var(--text)]">{t('importSettings.batchesRefusedRowsTheyRefused')}</h3>
            <p className="text-xs text-[var(--muted)]">{t('importSettings.eachRowBelowListedIts')}</p>
            <ul className="text-xs text-[var(--neg)] space-y-1" aria-label={t('importSettings.refusedRows')}>
              {result.errors.map(issue => (
                <li key={`${issue.row}-${issue.field ?? 'all'}-${issue.message}`}><span className="font-mono">{t('importSettings.row3', { row: issue.row })}</span>: {issue.message}</li>
              ))}
            </ul>
          </section>
        )}
      </section>

      <QuickBooksImport key={workspaceId} workspaceId={workspaceId} canManage={canImportAccounts} />
      <MigrationTrialBalanceProof key={workspaceId} workspaceId={workspaceId} />

      <EarlierEntriesCard />

      <XeroDocumentsImport />

      {recent.length > 0 && (
        <section className="ledger-card p-6 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-3" aria-labelledby="recent-imports">
          <h2 id="recent-imports" className="text-sm font-bold text-[var(--text)] inline-flex items-center gap-2"><History size={16} aria-hidden="true" /> {t('importSettings.recentImports')}</h2>
          <p className="text-xs text-[var(--muted)]">{t('importSettings.undoRemovesImportedRecordsNothing')}</p>
          <ul className="divide-y divide-[var(--line)]">
            {recent.map(r => (
              <li key={r.batchId} className="py-2 flex items-center justify-between gap-4 text-sm">
                <span className="text-[var(--text)]">{r.description}<span className="block text-xs text-[var(--muted)]">{r.timestamp.slice(0, 16).replace('T', ' ')}</span></span>
                <button type="button" disabled={busy || readingFile !== null} aria-busy={busyAction === 'undo' || undefined} onClick={() => undo(r.batchId)} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--brass-text)] link-affordance disabled:opacity-50">
                  <Undo2 size={14} aria-hidden="true" /> {busyAction === 'undo' ? t('importSettings.undoing') : t('importSettings.undo')}
                {busyAction === 'undo' && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
