/**
 * Settings → Import data (K-01): the file half of the import — reading and normalising the upload
 * (CSV/Excel/address-book/IIF), posting through the shared command runner, the recent imports list
 * and the sample download. Kept out of the screen so the screen holds only the review and the
 * posting until the user chooses (see Settings → Import data).
 */
import { db } from '../firebase';
import { collection, getDocs, limit, orderBy, query, where } from './db/firestore';
import { parseCsvChecked } from './csv';
import { assertReadableText } from '../areas/banking/domain/bankCsvRows';
import { parseExcelToRows } from './excelExport';
import { IMPORT_DEFINITIONS, type ImportIssue, type ImportKind } from './recordImport';
import { downloadCsv } from './csvExport';
import { normalizeFreshBooksCsv } from './freshBooksImport';
import { normalizeQuickBooksCsv } from './quickBooksCsvImport';
import { normalizeXeroCsv } from './xeroChartContactsImport';
import { normalizeWaveCsv } from './waveImport';
import { normalizeZohoBooksCsv } from './zohoBooksImport';
import { normalizeSage50Csv } from './sage50Import';
import { normalizeOdooCsv } from './odooImport';
import { decodeIifBytes, readIif, type IifReadResult } from './iifImport';
import {
  googleContactsToContactTable, isGoogleContactsHeader, vCardToContactTable,
  type ContactFileRead,
} from './contactFileImport';
import { runCommand, ServerCommandError } from './runCommand';
import { importWords } from '../locales/areas/import-words';
import { serverAnswer } from '../locales/serverAnswer';
import { useAuthStore } from '../stores/useAuthStore';
import { isViewOnlyMember } from './guestActor';

export type CsvSource = 'generic' | 'freshbooks' | 'quickbooks' | 'iif' | 'xero' | 'wave' | 'zoho' | 'sage' | 'odoo';

export const normalizeSourceTable = (source: CsvSource, kind: ImportKind, cells: string[][]): string[][] =>
  source === 'freshbooks' ? normalizeFreshBooksCsv(kind, cells) :
  source === 'quickbooks' ? normalizeQuickBooksCsv(kind, cells) :
  source === 'xero' ? normalizeXeroCsv(kind, cells) :
  source === 'wave' ? normalizeWaveCsv(kind, cells) :
  source === 'zoho' ? normalizeZohoBooksCsv(kind, cells) :
  source === 'sage' ? normalizeSage50Csv(kind, cells) :
  source === 'odoo' ? normalizeOdooCsv(kind, cells) : cells;

export const readCsvUpload = (text: string): string[][] => {
  assertReadableText(text);
  return parseCsvChecked(text);
};

export interface RecentImport {
  batchId: string;
  description: string;
  timestamp: string;
}

export async function post<T>(path: string, body: unknown, signal: AbortSignal, headers?: Record<string, string>): Promise<T> {
  try {
    return await runCommand<T>({ path, method: 'POST', body, signal, ...(headers ? { headers } : {}) });
  } catch (err) {
    // an import that fails per row still lists the rows, so the refusal's details are kept
    const data = ((err as ServerCommandError).body || {}) as { message?: string; details?: unknown };
    const error = new Error((err as ServerCommandError).message) as Error & { issues?: ImportIssue[] };
    if (Array.isArray(data.details) && data.details.every((d: unknown) => typeof (d as ImportIssue)?.row === 'number')) error.issues = data.details;
    throw error;
  }
}

export async function loadRecentImports(workspaceId: string): Promise<RecentImport[]> {
  if (!workspaceId) return [];
  // RC-12 pre-migration guard: viewers do not query auditLogs from the browser before the
  // writer-only read policy is applied in the database.
  if (isViewOnlyMember(useAuthStore.getState())) return [];
  try {
    const snap = await getDocs(query(collection(db, 'auditLogs'), where('workspaceId', '==', workspaceId), where('action', '==', 'records_imported'), orderBy('timestamp', 'desc'), limit(8)));
    return snap.docs.map(d => {
      const data = d.data();
      return { batchId: String(data.entityId || ''), description: serverAnswer(data.details?.description) || importWords.t('importFileReader.import'), timestamp: String(data.timestamp || '') };
    }).filter(r => r.batchId.startsWith('imp_'));
  } catch {
    return [];
  }
}

export function downloadSample(kind: ImportKind) {
  downloadCsv(`${kind}-import-template.csv`, IMPORT_DEFINITIONS[kind].fields.map(f => f.label), []);
}

export type ReadImportFile =
  | { type: 'iif'; iif: IifReadResult }
  | { type: 'spreadsheet'; cells: string[][]; contacts: ContactFileRead | null };

export async function readImportFile(file: File, kind: ImportKind, currency: string): Promise<ReadImportFile> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.iif') || lower.endsWith('.qbi')) {
    return { type: 'iif', iif: readIif(decodeIifBytes(await file.arrayBuffer()), currency) };
  }
  const isContact = kind === 'customers' || kind === 'vendors';
  if (lower.endsWith('.vcf')) {
    if (!isContact) throw new Error(importWords.t('importFileReader.chooseCustomersVendorsBeforeImporting'));
    return { type: 'spreadsheet', cells: [], contacts: vCardToContactTable(await file.text()) };
  }
  const cells = lower.endsWith('.xlsx')
    ? (await parseExcelToRows(await file.arrayBuffer())).map(r => r.map(c => (c === null || c === undefined ? '' : String(c).trim())))
    : readCsvUpload(await file.text());
  if (cells.length < 2) throw new Error(importWords.t('importFileReader.fileNeedsHeaderRowLeast'));
  const contacts = isContact && isGoogleContactsHeader(cells[0]) ? googleContactsToContactTable(cells) : null;
  return { type: 'spreadsheet', cells, contacts };
}
