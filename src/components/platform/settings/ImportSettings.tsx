import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { runCommand, ServerCommandError } from '../../../lib/runCommand';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AlertCircle, CheckCircle2, Download, FileUp, History, Loader2, Undo2, Upload } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { db } from '../../../firebase';
import { collection, getDocs, limit, orderBy, query, where } from '../../../lib/db/firestore';
import { parseCsvChecked } from '../../../lib/csv';
import { assertReadableText } from '../../../lib/bankCsvRows';
import { parseExcelToRows } from '../../../lib/excelExport';
import { cn, formatCurrency, getLocalDateISO } from '../../../lib/utils';
import {
  IMPORT_DEFINITIONS, IMPORT_KINDS, MAX_IMPORT_ROWS, applyMapping, guessMapping, openingStockCents, prepareImport,
} from '../../../lib/recordImport';
import type { FieldMapping, ImportIssue, ImportKind } from '../../../lib/recordImport';
import { downloadCsv } from '../../../lib/csvExport';
import { importPreviewRows } from '../../../lib/importPreview';
import { normalizeFreshBooksCsv } from '../../../lib/freshBooksImport';
import { normalizeQuickBooksCsv } from '../../../lib/quickBooksCsvImport';
import { normalizeXeroCsv } from '../../../lib/xeroChartContactsImport';
import { normalizeWaveCsv } from '../../../lib/waveImport';
import { normalizeZohoBooksCsv } from '../../../lib/zohoBooksImport';
import { normalizeSage50Csv } from '../../../lib/sage50Import';
import { normalizeOdooCsv } from '../../../lib/odooImport';
import { decodeIifBytes, readIif, type IifReadResult } from '../../../lib/iifImport';
import {
  contactImportDuplicates, googleContactsToContactTable, isGoogleContactsHeader, vCardToContactTable,
  type ContactFileRead,
} from '../../../lib/contactFileImport';
import type { ReviewContact } from '../../../lib/contactDuplicateReview';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useDataNeedsStore } from '../../../stores/useDataNeedsStore';
import { isCollectionCapped } from '../../../lib/ledgerCollections';
import { reconcileImportCounts } from '../../../lib/importCountReconciliation';
import { importChunks, chunkIssues, type ImportChunk } from '../../../lib/importChunks';
import ImportDuplicateChoices from './ImportDuplicateChoices';
import { duplicatesToSend, importDoneMessage, undoDoneMessage, type DuplicateChoice, type DuplicateOutcome, type ImportMatch } from '../../../lib/importDuplicateChoices';
import ImportCountsSummary from './ImportCountsSummary';
import { cleanupContactImportRows } from '../../../lib/contactImportCleanup';
import { MigrationTrialBalanceProof } from './MigrationTrialBalanceProof';
import ContactImportQualityReview from './ContactImportQualityReview';
import XeroDocumentsImport from './XeroDocumentsImport';
import { inBackground } from '../../../lib/inBackground';

import { BRAND_NAME } from '../../../config/brand';
import { RowTable } from '../../ui/RowTable';
/** PREV-6: a garbled (non-UTF-8) or cut-off CSV is refused whole, with a message. */
const readCsvUpload = (text: string): string[][] => {
  assertReadableText(text);
  return parseCsvChecked(text);
};

type CsvSource = 'generic' | 'freshbooks' | 'quickbooks' | 'iif' | 'xero' | 'wave' | 'zoho' | 'sage' | 'odoo';
const normalizeSourceTable = (source: CsvSource, kind: ImportKind, cells: string[][]): string[][] =>
  source === 'freshbooks' ? normalizeFreshBooksCsv(kind, cells) :
  source === 'quickbooks' ? normalizeQuickBooksCsv(kind, cells) :
  source === 'xero' ? normalizeXeroCsv(kind, cells) :
  source === 'wave' ? normalizeWaveCsv(kind, cells) :
  source === 'zoho' ? normalizeZohoBooksCsv(kind, cells) :
  source === 'sage' ? normalizeSage50Csv(kind, cells) :
  source === 'odoo' ? normalizeOdooCsv(kind, cells) : cells;
// E-29: an IIF carries several list sections at once, so the file is read once and its section for
// the chosen kind is used (readIif in src/lib/iifImport.ts).

/**
 * Settings → Import data (K-01): customers, vendors, items or accounts from a CSV or Excel file.
 * The file is read in the browser, columns are matched by header name (changeable), every row is
 * checked with the same rules the server uses (src/lib/recordImport.ts), and the server saves
 * all rows at once or none. Recent imports can be undone.
 */

interface ImportResult extends DuplicateOutcome {
  batchId: string | null;
  /** every batch id when the file imported as several chunks, oldest first */
  batchIds?: string[];
  created: number;
  skipped: ImportIssue[];
  openingStockCents: number;
  dryRun: boolean;
  /** rows refused by any chunk's server check, with their file row numbers */
  errors?: ImportIssue[];
}

interface RecentImport {
  batchId: string;
  description: string;
  timestamp: string;
}

const KIND_HELP: Record<ImportKind, string> = {
  customers: 'Name, email, phone, address, tax ID, terms…',
  vendors: 'Name, email, phone, address, category, 1099…',
  items: 'Name, SKU, price, cost, quantity on hand…',
  accounts: 'Name, code, type (asset, bank, income…)',
};

async function post<T>(path: string, body: unknown, signal: AbortSignal): Promise<T> {
  try {
    return await runCommand<T>({ path, method: 'POST', body, signal });
  } catch (err) {
    // an import that fails per row still lists the rows, so the refusal's details are kept
    const data = ((err as ServerCommandError).body || {}) as { message?: string; details?: unknown };
    const error = new Error((err as ServerCommandError).message) as Error & { issues?: ImportIssue[] };
    if (Array.isArray(data.details) && data.details.every((d: unknown) => typeof (d as ImportIssue)?.row === 'number')) error.issues = data.details;
    throw error;
  }
}

async function loadRecentImports(workspaceId: string): Promise<RecentImport[]> {
  if (!workspaceId) return [];
  try {
    const snap = await getDocs(query(collection(db, 'auditLogs'), where('workspaceId', '==', workspaceId), where('action', '==', 'records_imported'), orderBy('timestamp', 'desc'), limit(8)));
    return snap.docs.map(d => {
      const data = d.data();
      return { batchId: String(data.entityId || ''), description: String(data.details?.description || 'Import'), timestamp: String(data.timestamp || '') };
    }).filter(r => r.batchId.startsWith('imp_'));
  } catch {
    return [];
  }
}

function downloadSample(kind: ImportKind) {
  downloadCsv(`${kind}-import-template.csv`, IMPORT_DEFINITIONS[kind].fields.map(f => f.label), []);
}

type ReadImportFile =
  | { type: 'iif'; iif: IifReadResult }
  | { type: 'spreadsheet'; cells: string[][]; contacts: ContactFileRead | null };

async function readImportFile(file: File, kind: ImportKind): Promise<ReadImportFile> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.iif') || lower.endsWith('.qbi')) {
    return { type: 'iif', iif: readIif(decodeIifBytes(await file.arrayBuffer())) };
  }
  const isContact = kind === 'customers' || kind === 'vendors';
  if (lower.endsWith('.vcf')) {
    if (!isContact) throw new Error('Choose Customers or Vendors before importing an address book.');
    return { type: 'spreadsheet', cells: [], contacts: vCardToContactTable(await file.text()) };
  }
  const cells = lower.endsWith('.xlsx')
    ? (await parseExcelToRows(await file.arrayBuffer())).map(r => r.map(c => (c === null || c === undefined ? '' : String(c).trim())))
    : readCsvUpload(await file.text());
  if (cells.length < 2) throw new Error('The file needs a header row and at least one row of data.');
  const contacts = isContact && isGoogleContactsHeader(cells[0]) ? googleContactsToContactTable(cells) : null;
  return { type: 'spreadsheet', cells, contacts };
}

export default function ImportSettings() {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const userId = useAuthStore(s => s.user?.uid);
  const role = useCurrentRole();
  if (role === 'viewer') {
    return (
      <div className="ledger-card p-8 bg-[var(--surface)] border border-[var(--line)] rounded-2xl text-sm text-[var(--muted)]">
        Importing data needs the bookkeeper, accountant or owner role.
      </div>
    );
  }
  return <WorkspaceImportSettings key={JSON.stringify([userId, workspaceId])} workspaceId={workspaceId} userId={userId} canImportAccounts={role === 'owner' || role === 'accountant'} />;
}

function WorkspaceImportSettings({ workspaceId, userId, canImportAccounts }: { workspaceId: string; userId?: string; canImportAccounts: boolean }) {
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
      toast.error('This address-book file imports as customers or vendors. Choose a different file for items or accounts.');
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
    const isCurrentRead = () => isCurrent() && readVersion.current === version;
    clearFile();
    resetResults();
    resetContactCleanupAcceptance();
    setPhoneCountry('');
    setFileError('');
    setReadingFile(file.name);
    try {
      const upload = await readImportFile(file, kind);
      if (!isCurrentRead()) return;
      if (upload.type === 'iif') {
        const rowsForKind = upload.iif.tables[kind];
        setIif(upload.iif);
        setSource('iif');
        setMapping(rowsForKind.length ? guessMapping(kind, rowsForKind[0]) : {});
        if (!upload.iif.counts[kind]) toast.error(`This IIF has no ${definition.label.toLowerCase()} section. Choose the type that the file does contain.`);
      } else {
        const nextSource = source === 'iif' ? 'generic' : source;
        const converted = upload.contacts?.table ?? normalizeSourceTable(nextSource, kind, upload.cells);
        setSource(nextSource);
        setRawTable(upload.cells);
        setContactFile(upload.contacts);
        setMapping(converted.length ? guessMapping(kind, converted[0]) : {});
        if (upload.contacts && converted.length < 2) toast.error(upload.contacts.problems[0] ?? 'No contacts could be read from this file.');
      }
      setFileName(file.name);
    } catch (err) {
      if (isCurrentRead()) setFileError(`${file.name} could not be read: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      if (isCurrentRead()) setReadingFile(null);
    }
  };

  const runPending = async (action: (signal: AbortSignal) => Promise<void>) => {
    if (pendingAction.current || readingFile || !isCurrent()) return;
    const controller = new AbortController();
    pendingAction.current = controller;
    setBusy(true);
    try {
      await action(controller.signal);
    } finally {
      pendingAction.current = null;
      if (isCurrent()) setBusy(false);
    }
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

  const send = (dryRun: boolean) => ready && runPending(async signal => {
    setCheck(null);
    setServerIssues([]);
    try {
      // One request per chunk, in file order. A refused chunk is reported with its rows' problems;
      // the rest of the file still imports, and the pooled result names every refused batch.
      const chunkOutcomes: Array<{ chunk: ImportChunk<unknown>; res: ImportResult | null; issues: ImportIssue[]; message: string }> = [];
      for (const chunk of chunks) {
        if (!isCurrent()) return;
        const duplicates = duplicatesForChunk(chunk);
        const body = { kind, rows: chunk.rows, dryRun, ...(stockCents > 0 ? { openingDate } : {}), ...(duplicates ? { duplicates } : {}) };
        try {
          const res = await post<ImportResult>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/import-records`, body, signal);
          chunkOutcomes.push({ chunk, res, issues: [], message: '' });
        } catch (err) {
          const issuesFromServer = (err as { issues?: ImportIssue[] }).issues;
          chunkOutcomes.push({ chunk, res: null, issues: issuesFromServer ?? [], message: err instanceof Error ? err.message : '' });
        }
      }
      if (!isCurrent()) return;

      // file row numbers, not chunk row numbers, for every refused row
      const issues = chunkOutcomes.flatMap(outcome => outcome.res ? [] : chunkIssues(outcome.issues, outcome.chunk));
      const created = chunkOutcomes.reduce((sum, outcome) => sum + (outcome.res?.created ?? 0), 0);
      const updated = chunkOutcomes.reduce((sum, outcome) => sum + (outcome.res?.updated ?? 0), 0);
      const skipped = chunkOutcomes.flatMap(outcome => outcome.res?.skipped ?? []);
      const openingStock = chunkOutcomes.reduce((sum, outcome) => sum + (outcome.res?.openingStockCents ?? 0), 0);
      const batchIds = chunkOutcomes.map(outcome => outcome.res?.batchId).filter((id): id is string => Boolean(id));
      // matches carry chunk-local rows; re-base them to the file's row numbers before rendering
      const matchesValue = chunkOutcomes.flatMap(outcome => (outcome.res?.matches ?? []).map(match => ({
        ...match,
        row: outcome.chunk.firstRowNumber + (match.row - 2),
      })));
      const result: ImportResult = { created, updated, skipped, batchId: batchIds.length === 1 ? batchIds[0] : null, batchIds: batchIds.length > 1 ? batchIds : undefined, openingStockCents: openingStock, dryRun, errors: issues, matches: matchesValue };

      if (dryRun) {
        setCheck(result);
        setMatches(matchesValue.length > 0 ? matchesValue : null);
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
        toast.error(refusedCount === chunkOutcomes.length ? (firstMessage || `The import was refused — ${issues.length} row(s) must be fixed first`) : `${refusedCount} of ${chunkOutcomes.length} batch(es) refused — the ${issues.length} row(s) they refused are listed below.`);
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
      toast.error(err instanceof Error ? err.message : 'The import failed');
    }
  });

  const undo = (batchId: string) => runPending(async signal => {
    try {
      const res = await post<{ removed: number; kept: string[]; restored?: number; changedSince?: string[] }>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/import-records/${encodeURIComponent(batchId)}/undo`, {}, signal);
      if (!isCurrent()) return;
      toast.success(undoDoneMessage(res));
      if (result?.batchId === batchId) setResult(null);
      loadRecent();
    } catch (err) {
      if (!isCurrent()) return;
      toast.error(err instanceof Error ? err.message : 'The import could not be undone');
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
            <h2 id="import-title" className="text-xl font-bold text-[var(--text)]">Import data</h2>
            <p className="text-xs text-[var(--muted)]">Bring in customers, vendors, items or your chart of accounts from a spreadsheet (CSV or Excel). Nothing is saved until every row is correct.</p>
          </div>
        </div>

        <div className="flex flex-wrap gap-3 items-end">
          <label className="text-xs font-bold flex flex-col gap-1">CSV source
            <select aria-label="CSV source" value={source} disabled={busy || readingFile !== null} onChange={e => {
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
              <option value="generic">Standard spreadsheet / CSV template</option><option value="freshbooks">FreshBooks CSV</option><option value="quickbooks">QuickBooks Online CSV</option><option value="iif">QuickBooks Desktop IIF</option><option value="xero">Xero CSV (chart or contacts)</option><option value="wave">Wave customers CSV</option><option value="zoho">Zoho Books CSV</option><option value="sage">Sage 50 CSV</option><option value="odoo">Odoo CSV export</option>
            </select>
          </label>
          {source === 'freshbooks' && <p className="text-xs text-[var(--muted)]">Choose a FreshBooks Clients, Vendors, or Items export. We combine name and address columns for preview, then use the normal validated import. No transactions are imported. <a className="underline" href="https://support.freshbooks.com/hc/en-us/articles/360032628152-How-do-I-export-my-data" target="_blank" rel="noopener noreferrer">Export instructions</a>.</p>}
          {source === 'iif' && <p className="text-xs text-[var(--muted)]">Choose the <strong>.iif</strong> file QuickBooks Desktop writes (File → Utilities → Export → Lists). Accounts, customers, vendors and items are read; the file&rsquo;s journals, invoices, bills and payments are <strong>not</strong> imported — a list import never posts. Nothing is guessed: a row with an unknown account type or no name is listed with its line number.</p>}
          {source === 'quickbooks' && <p className="text-xs text-[var(--muted)]">Choose a QuickBooks Online Account List, Customer Contact List, Vendor Contact List, or Products &amp; Services export. Put headers on the first row; review mappings and check before importing. Account balances, existing stock quantities and transactions are not carried over. <a className="underline" href="https://quickbooks.intuit.com/learn-support/en-us/help-article/list-management/export-reports-lists-data-quickbooks-online/L1xleDrLp_US_en_US" target="_blank" rel="noopener noreferrer">QBO export instructions</a>.</p>}
          {source === 'xero' &&<p className="text-xs text-[var(--muted)]">Choose a Xero <strong>Chart of Accounts export</strong> (Accounting → Chart of accounts → Export) as &ldquo;Accounts&rdquo;, or a Xero <strong>contacts</strong> CSV as &ldquo;Customers&rdquo; or &ldquo;Vendors&rdquo; — a Xero contacts file is mixed, and you pick the list. Columns are read by their documented names; required columns missing from a re-arranged file fail the check rather than being guessed. Xero invoice/bill exports use the panel below instead. No balances, YTD figures or transactions are imported. <a className="underline" href="https://central.xero.com/0/article/Export-or-print-your-chart-of-accounts" target="_blank" rel="noopener noreferrer">Xero Central export steps</a>.</p>}
          {source === 'wave' && <p className="text-xs text-[var(--muted)]">Choose the customers CSV Wave exports (Sales &amp; Payments → Customers → Import or Export) as &ldquo;Customers&rdquo;. Wave has no vendor CSV export to key on, and a Wave chart-of-accounts CSV already reads through the standard spreadsheet source — its account-type names are recognised. Wave&rsquo;s accountants&rsquo; download is transactions, never imported here. <a className="underline" href="https://support.waveapps.com/hc/en-us/articles/208623076-Import-a-customer-list" target="_blank" rel="noopener noreferrer">Wave&rsquo;s customer CSV columns</a>.</p>}
          {source === 'zoho' && <p className="text-xs text-[var(--muted)]">Choose a Zoho Books export (Customers, Vendors, Items, or Chart of Accounts). Zoho&rsquo;s export fields are the user&rsquo;s choice, so the reader keys on Zoho&rsquo;s documented field names; an export whose fields don&rsquo;t include a required column fails the check instead of being guessed, and a Zoho-specific account type (for example Payment Clearing Account) is listed as a row to fix, never reclassified. Item prices and purchase rates import as catalogue figures — stock quantities are never staged. <a className="underline" href="https://www.zoho.com/us/books/help/import-export/export.html" target="_blank" rel="noopener noreferrer">Zoho export steps</a>.</p>}
          {source === 'odoo' && <p className="text-xs text-[var(--muted)]">Choose an Odoo list export (Contacts, Products or Chart of Accounts: select the rows, then Export). Field labels and the import-compatible technical names are both read. An account type with no {BRAND_NAME} counterpart (Off-Balance Sheet, Current Year Earnings) is listed as a row to fix, never reclassified; balances and quantities on hand are never imported. Then check the totals with the trial-balance check below: it reads a CSV with Account, Debit and Credit columns, so save Odoo's ending balances in that shape. <a className="underline" href="https://www.odoo.com/documentation/17.0/applications/essentials/export_import_data.html" target="_blank" rel="noopener noreferrer">Odoo export steps</a>.</p>}
          {source === 'sage' && <p className="text-xs text-[var(--muted)]">Choose a Sage 50 (US) export written by Select Import/Export (CUSTOMER.CSV, VENDOR.CSV, CHART.CSV or ITEM.CSV). The chart&rsquo;s numeric account-type code is translated only through Sage&rsquo;s documented table; codes with no {BRAND_NAME} counterpart (retainage, accumulated depreciation) are left for you to fix in the preview, and the export-only columns (current balance, period totals) are never imported. <a className="underline" href="https://help-sage50.na.sage.com/en-us/2023/Content/Importing_Exporting/Import_Export_Fields/IEFIELDS_Chart_of_Accounts.htm" target="_blank" rel="noopener noreferrer">Sage 50 export field lists</a>.</p>}

          {contactFile && (
            <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-1" role="status">
              <p className="text-xs text-[var(--text)]">
                Address book read: <strong>{contactFile.table.length - 1}</strong> contact{contactFile.table.length === 2 ? '' : 's'}. Extra email addresses and phone numbers were kept in each contact&rsquo;s notes, not dropped.
              </p>
              {contactFile.problems.length > 0 && (
                <ul className="text-xs text-[var(--neg)] space-y-0.5" aria-label="Contacts that were not imported">
                  {contactFile.problems.map(problem => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {iif && (
            <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-1" role="status">
              <p className="text-xs text-[var(--text)]">
                IIF read: <strong>{iif.counts.accounts}</strong> accounts · <strong>{iif.counts.customers}</strong> customers ·{' '}
                <strong>{iif.counts.vendors}</strong> vendors · <strong>{iif.counts.items}</strong> items.
              </p>
              {iif.counts[kind] > 0 && table.length === 0 && (
                <p className="text-xs text-[var(--muted)]">This section was processed. Choose another section or file.</p>
              )}
              {iif.transactionsRefused > 0 && (
                <p className="text-xs text-[var(--warn)]" role="alert">
                  This file also holds <strong>{iif.transactionsRefused}</strong> transaction record{iif.transactionsRefused === 1 ? '' : 's'} (journals, invoices, bills or payments). They were <strong>not</strong> imported: this import moves lists only and never posts.
                </p>
              )}
              {iif.unknownSections.length > 0 && (
                <p className="text-xs text-[var(--muted)]">Not imported (sections this import does not handle): {iif.unknownSections.join(', ')}.</p>
              )}
              {iif.skipped.length > 0 && (
                <ul className="text-xs text-[var(--neg)] space-y-0.5" aria-label="IIF rows that were not imported">
                  {iif.skipped.map(entry => (
                    <li key={`iif-${entry.line}-${entry.type}`}>Line {entry.line} ({entry.type}): {entry.reason}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        <fieldset className="space-y-3" disabled={busy || readingFile !== null}>
          <legend className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">1. What are you importing?</legend>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {IMPORT_KINDS.map(k => {
              const disabled = k === 'accounts' && !canImportAccounts;
              return (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kind === k}
                  disabled={disabled}
                  title={disabled ? 'Only owners and accountants can change the chart of accounts' : undefined}
                  onClick={() => chooseKind(k)}
                  className="option-state text-start p-4 rounded-xl border border-[var(--line)] bg-[var(--panel)] hover:border-[var(--brass-line)] transition-colors disabled:opacity-50"
                >
                  <span className="block font-bold text-sm text-[var(--text)]">{IMPORT_DEFINITIONS[k].label}</span>
                  <span className="block text-xs text-[var(--muted)] mt-1">{KIND_HELP[k]}</span>
                </button>
              );
            })}
          </div>
          <button type="button" onClick={() => downloadSample(kind)} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--brass-text)] hover:underline">
            <Download size={14} aria-hidden="true" /> Download an empty {definition.label.toLowerCase()} template
          </button>
        </fieldset>

        <div className="space-y-2">
          <label htmlFor="import-file" className="text-xs font-bold uppercase tracking-wider text-[var(--muted)] block">2. Choose the file</label>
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
                <FileUp size={14} aria-hidden="true" /> {fileName} · {Math.max(0, table.length - 1)} row{table.length === 2 ? '' : 's'}
              </span>
            )}
          </div>
          {readingFile && <p role="status" className="text-xs text-[var(--muted)]">Reading {readingFile}…</p>}
          {fileError && <p role="alert" className="text-xs text-[var(--neg)]">{fileError} Choose a file to try again.</p>}
          <p className="text-xs text-[var(--muted)]">The first row must be the column names. A file larger than {MAX_IMPORT_ROWS} rows is imported in batches of at most {MAX_IMPORT_ROWS} rows — every row is covered, in file order, and every problem is listed with its row number. For customers and vendors you can also choose an address book: a vCard (.vcf) from your phone, Outlook or Apple Contacts, or the CSV Google Contacts exports — names, emails, phones and addresses are matched for you and every contact is still checked before anything is saved.</p>
        </div>

        {table.length > 1 && (
          <fieldset className="space-y-3" disabled={busy}>
            <legend className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">3. Match the columns</legend>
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
                    <option value={-1}>(not in the file)</option>
                    {columns.map(c => <option key={c.position} value={c.position}>{c.name || `Column ${c.position + 1}`}</option>)}
                  </select>
                </div>
              ))}
            </div>
          </fieldset>
        )}

        {table.length > 1 && (
          <div className="space-y-4" aria-live="polite">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">4. Check and import</h3>
            <p className="text-sm text-[var(--text)]">
              <strong>{prepared.records.length}</strong> row{prepared.records.length === 1 ? '' : 's'} ready
              {issues.length > 0 && <>, <strong className="text-[var(--neg)]">{new Set(issues.map(i => i.row)).size}</strong> with problems (fix them in the file and choose it again)</>}.
              {batched && <span className="text-[var(--muted)]"> This file has more than {MAX_IMPORT_ROWS} rows; it is imported in {chunks.length} batches of up to {MAX_IMPORT_ROWS} rows.</span>}
            </p>

            {(kind === 'customers' || kind === 'vendors') && prepared.records.length > 0 && (
              <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2">
                <h4 className="text-xs font-bold text-[var(--text)]">Duplicate check</h4>
                {contactsIncomplete && <p role="alert" className="text-xs text-[var(--neg)]">The existing contact list is incomplete or failed to load. This check may miss matches; retry loading or review contacts before importing.</p>}
                {contactsLoading || !duplicateCheck ? (
                  <p className="text-xs text-[var(--muted)]">Still loading your existing {kind === 'customers' ? 'customers' : 'vendors'} — the check against them will appear here before you import.</p>
                ) : (
                  <>
                    {duplicateCheck.incomplete && <p role="alert" className="text-xs text-[var(--neg)]">Some potential matches were omitted because the comparison limit was reached. Review contacts before importing.</p>}
                    {duplicateCheck.willSkipTotal === 0 && duplicateCheck.possibleTotal === 0 && !contactsIncomplete && !duplicateCheck.incomplete && (
                      <p className="text-xs text-[var(--muted)]">No matches were found in the loaded {kind === 'customers' ? 'customer' : 'vendor'} list using the available comparison rules. Review before importing; this is not a guarantee.</p>
                    )}
                    {duplicateCheck.willSkipTotal > 0 && (
                      <>
                        <p className="text-xs text-[var(--text)]"><strong>{duplicateCheck.willSkipTotal}</strong> row{duplicateCheck.willSkipTotal === 1 ? '' : 's'} {duplicateCheck.willSkipTotal === 1 ? 'has' : 'have'} exactly the same name as a {kind === 'customers' ? 'customer' : 'vendor'} already here, so the server is expected to skip {duplicateCheck.willSkipTotal === 1 ? 'it' : 'them'} if the existing record is still present.</p>
                        <ul className="text-xs text-[var(--muted)] space-y-0.5" aria-label="Rows that will be skipped as duplicates">
                          {duplicateCheck.willSkip.map(d => (
                            <li key={`skip-${d.row}`}>Row {d.row}: &ldquo;{d.name}&rdquo; matches &ldquo;{d.existingName}&rdquo;</li>
                          ))}
                        </ul>
                      </>
                    )}
                    {duplicateCheck.possibleTotal > 0 && (
                      <>
                        <p className="text-xs text-[var(--text)]"><strong>{duplicateCheck.possibleTotal}</strong> potential match{duplicateCheck.possibleTotal === 1 ? '' : 'es'} share an email address, phone number or tax ID with an existing {kind === 'customers' ? 'customer' : 'vendor'} but the name is different. A row with the same email address or tax ID is skipped unless you choose otherwise after the check; a shared phone number alone still makes a separate record. Check these first:</p>
                        <ul className="text-xs text-[var(--muted)] space-y-0.5" aria-label="Rows that look like existing contacts">
                          {duplicateCheck.possible.map(d => (
                            <li key={`possible-${d.row}:${d.existingId}`}>Row {d.row}: &ldquo;{d.name}&rdquo; looks like &ldquo;{d.existingName}&rdquo; (same {d.signals.map(s => (s === 'tax-id' ? 'tax ID' : s === 'email' ? 'email address' : 'phone number')).join(' and ')})</li>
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
              <div className="max-h-64 overflow-auto border border-[var(--line)] rounded-xl">
                <RowTable
                  rowHeaderColumn={false}
                  rowClassName="border-t border-[var(--line)]"
                  caption={(<>Rows with problems</>)}
                  rows={issuesAfterPreview.slice(0, 200)}
                  rowKey={issue => `${issue.row}:${issue.field ?? ''}:${issue.message}`}
                  headRowClassName="bg-[var(--panel)] text-[var(--muted)]"
                  bodyClassName=""
                  columns={[
                    { header: "Row", className: "px-3 py-1.5 font-mono", headClassName: "text-left px-3 py-2", cell: (issue) => issue.row },
                    { header: "Problem", className: "px-3 py-1.5 text-[var(--text)]", headClassName: "text-left px-3 py-2", cell: (issue) => (<><AlertCircle size={12} className="inline mr-1 text-[var(--neg)]" aria-hidden="true" />{issue.message}</>) },
                  ]}
                />
                {issuesAfterPreview.length > 200 && (
                  <p className="border-t border-[var(--line)] px-3 py-2 text-xs text-[var(--muted)]">
                    Showing the first 200 of {issuesAfterPreview.length} rows with problems. Fix these and check again to see the rest.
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
                    First {previewRows.length} row{previewRows.length === 1 ? '' : 's'} to review
                  </h4>
                  <p className="text-xs text-[var(--muted)]">
                    Nothing is written yet. A row marked <strong>Will be refused</strong> is not imported until the file is fixed,
                    and its reason is shown in the row. The server checks again for existing records when you import.
                    {refused > 0 && <> <strong className="text-[var(--neg)]">{refused}</strong> of these {previewRows.length > 1 ? `${previewRows.length} shown` : 'shown'} will be refused.</>}
                  </p>
                  <div className="overflow-auto border border-[var(--line)] rounded-xl max-h-96">
                    <RowTable
caption={"First rows to import"}
captionClassName={"sr-only"}
tableClassName={"w-full text-xs"}
headRowClassName={"bg-[var(--panel)] text-[var(--muted)]"}
bodyClassName={''}
rows={previewRows}
rowKey={row => row.row}
rowHeaderColumn={false}
rowClassName={row => cn('border-t border-[var(--line)]', row.problems.length > 0 && 'bg-[var(--neg-soft,var(--panel))]')}
columns={[
{ header: "Row", headClassName: "text-left px-3 py-2", className: "px-3 py-1.5 font-mono", cell: row => (row.row) },
{ over: shownFields, head: f => (f.label), headClassName: "text-left px-3 py-2", className: "px-3 py-1.5 text-[var(--text)]", cell: (row, f) => { const value = row.values[f.key];
                              const shown = f.type === 'money' && typeof value === 'number' ? formatCurrency(value, bookCurrency) : value === undefined ? '' : String(value);
return (shown); } },
{ header: "Result", headClassName: "text-left px-3 py-2", className: "px-3 py-1.5", cell: row => (<>{row.problems.length > 0 && <span className="inline-flex items-start gap-1 text-[var(--neg)]"><AlertCircle size={12} className="mt-0.5 shrink-0" aria-hidden="true" />Will be refused: {row.problems.join('; ')}</span>}
                              {row.problems.length === 0 && (skippedByRow.has(row.row)
                                ? <span className="text-[var(--muted)]">Skipped in check: {skippedByRow.get(row.row)}</span>
                                : <span className="inline-flex items-center gap-1 text-[var(--pos)]"><CheckCircle2 size={12} aria-hidden="true" />{check ? 'Ready to import' : 'Passed file checks'}</span>)}</>) }
]}
/>
                  </div>
                </div>
              );
            })()}

            {stockCents > 0 && (
              <div className="p-4 rounded-xl border border-[var(--line)] bg-[var(--panel)] space-y-2">
                <p className="text-xs text-[var(--text)]">
                  Opening stock worth <strong>{formatCurrency(stockCents, bookCurrency)}</strong> (quantity × cost) will be recorded in the books:
                  Inventory is increased and Opening Balance Equity is credited, on this date.
                </p>
                <label htmlFor="opening-date" className="text-xs font-semibold text-[var(--text)] mr-2">Opening stock date</label>
                <input id="opening-date" type="date" value={openingDate} disabled={busy} onChange={e => { setOpeningDate(e.target.value); resetResults(); }} className="input-field px-3 py-1.5 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-sm text-[var(--text)]" />
              </div>
            )}

            {check && (
              <p className="text-sm text-[var(--text)]">
                Check: {check.created} new {definition.label.toLowerCase()} will be added
                {check.skipped.length > 0 && <> and {check.skipped.length} skipped because they already exist ({check.skipped.slice(0, 3).map(s => s.message.replace(/ already exists$/, '')).join(', ')}{check.skipped.length > 3 ? '…' : ''})</>}.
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
              <button type="button" disabled={!ready || busy} onClick={() => send(true)} className="px-4 py-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm font-semibold text-[var(--text)] disabled:opacity-50">
                Check against existing {definition.label.toLowerCase()}
              </button>
              <button type="button" disabled={!ready || busy} onClick={() => send(false)} className="px-4 py-2 rounded-lg bg-[var(--brass)] text-sm font-bold text-[var(--on-brass)] disabled:opacity-50 inline-flex items-center gap-2">
                {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
                Import {prepared.records.length} {definition.label.toLowerCase()}
              </button>
            </div>
          </div>
        )}

        {result && (
          <section className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-4 space-y-3" aria-labelledby="import-count-proof-title" aria-live="polite">
            <h3 id="import-count-proof-title" className="text-sm font-bold text-[var(--text)]">Import count comparison</h3>
            <p className="text-xs text-[var(--muted)]">Compares submitted spreadsheet records with the server response for this import. It does not check the trial balance, cash, receivables, payables, taxes or saved ledger amounts.</p>
            <div className="overflow-x-auto">
              <RowTable
caption={"Source record counts and server-reported import counts"}
captionClassName={"sr-only"}
tableClassName={"w-full text-sm"}
headRowClassName={''}
headerRowClassName={"border-b border-[var(--line)]"}
bodyClassName={"text-[var(--text)]"}
rows={([
                    ['Source data rows', countProof?.sourceRows],
                    ['Validated rows submitted', countProof?.preparedRows],
                    ['Reported as created', countProof?.created],
                    ['Reported as existing (skipped)', countProof?.skipped],
                    ['Reported as existing (updated)', countProof?.updated],
                    ['Submitted rows not accounted for', countProof?.unexplained],
                  ] as Array<[string, number | undefined]>)}
rowKey={([label, _value]) => label}
rowHeaderClassName={''}
rowClassName={"border-b border-[var(--line)]"}
columns={[
{ header: "Measurement", headClassName: "py-2 text-left", className: "py-2 text-left font-normal", cell: ([label, _value]) => (label) },
{ header: "Count", headClassName: "py-2 text-right", className: "py-2 text-right tabular-nums font-mono", cell: ([_label, value]) => (value === undefined ? 'Not available' : value) }
]}
/>
            </div>
            <p className="text-xs font-semibold text-[var(--text)]" role="status">
              {countProof?.status === 'counts-explained' ? 'Counts explained by the server response — financial reconciliation not verified.' :
                countProof?.status === 'review-required' ? 'Count differences need review. Do not treat this as a verified migration.' :
                'Import comparison unavailable. Do not treat this as a verified migration.'}
            </p>
          </section>
        )}

        {result && (result.batchId || result.created > 0 || result.batchIds?.length) && (
          <div className="p-4 rounded-xl border border-[var(--line)] bg-[var(--panel)] flex items-start justify-between gap-4 flex-wrap" role="status">
            <div className="text-sm text-[var(--text)]">
              <CheckCircle2 size={16} className="inline mr-1.5 text-[var(--pos)]" aria-hidden="true" />
              Imported {result.created} {definition.label.toLowerCase()}{result.batchIds ? ` across ${result.batchIds.length} batches` : ''}.
              {(result.updated ?? 0) > 0 && <> Updated {result.updated} already there.</>}
              {result.skipped.length > 0 && <> Skipped {result.skipped.length} that already existed.</>}
              {result.openingStockCents > 0 && <> Opening stock of {formatCurrency(result.openingStockCents, bookCurrency)} recorded.</>}
            </div>
            {result.batchId && (
              <button type="button" disabled={busy} onClick={() => undo(String(result.batchId))} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--brass-text)] hover:underline disabled:opacity-50">
                <Undo2 size={14} aria-hidden="true" /> Undo this import
              </button>
            )}
          </div>
        )}

        {result && result.errors && result.errors.length > 0 && (
          <section className="rounded-xl border border-[var(--neg-line,var(--line))] bg-[var(--panel)] p-4 space-y-2" aria-labelledby="refused-rows-title" role="alert">
            <h3 id="refused-rows-title" className="text-sm font-bold text-[var(--text)]">Batches refused — the rows they refused were not imported</h3>
            <p className="text-xs text-[var(--muted)]">Each row below is listed with its file row number and the reason. Fix the file and import the rows again.</p>
            <ul className="text-xs text-[var(--neg)] space-y-1" aria-label="Refused rows">
              {result.errors.map(issue => (
                <li key={`${issue.row}-${issue.field ?? 'all'}-${issue.message}`}><span className="font-mono">Row {issue.row}</span>: {issue.message}</li>
              ))}
            </ul>
          </section>
        )}
      </section>

      <XeroDocumentsImport />

      <MigrationTrialBalanceProof key={workspaceId} workspaceId={workspaceId} />

      {recent.length > 0 && (
        <section className="ledger-card p-6 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-3" aria-labelledby="recent-imports">
          <h2 id="recent-imports" className="text-sm font-bold text-[var(--text)] inline-flex items-center gap-2"><History size={16} aria-hidden="true" /> Recent imports</h2>
          <p className="text-xs text-[var(--muted)]">Undo removes the imported records nothing uses yet; records already on invoices, bills or ledger entries are kept.</p>
          <ul className="divide-y divide-[var(--line)]">
            {recent.map(r => (
              <li key={r.batchId} className="py-2 flex items-center justify-between gap-4 text-sm">
                <span className="text-[var(--text)]">{r.description}<span className="block text-xs text-[var(--muted)]">{r.timestamp.slice(0, 16).replace('T', ' ')}</span></span>
                <button type="button" disabled={busy || readingFile !== null} onClick={() => undo(r.batchId)} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--brass-text)] hover:underline disabled:opacity-50">
                  <Undo2 size={14} aria-hidden="true" /> Undo
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
