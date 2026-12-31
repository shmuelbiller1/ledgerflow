/**
 * A bank statement handed in by a connected AI goes through the existing bank import (`journal.bulk`): same
 * statement-row duplicate check, same account checks, same audit. The file is read from the bytes kept at hand-in;
 * the server never fetches an address.
 */
import crypto from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { z } from 'zod';
import type { Firestore } from '../../../server/db/firestore';
import { AgentGrantRefused, grantMeetsTwoStep, type AgentGrantContext } from '../../../server/auth/agentGrant';
import { LEDGER_WRITER_ROLES } from '../../../server/middleware/requireLedgerWriter';
import { findPartnerFile, decodeStoredBytes } from '../../connect-ai/server';
import { PARTNER_FILE_UPLOAD_MAX_BYTES } from '../../../lib/agentPartnerContract';
import { parseStatementRows, MAX_STATEMENT_ROWS } from '../domain/bankStatementFile';
import { assertReadableText } from '../domain/bankCsvRows';
import { parseCsvChecked } from '../../../lib/csv';
import { statementIdentities } from '../../../lib/statementLines';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { commandRegistry } from '../../../server/commands/defaultRegistry';
import { runRegisteredCommand } from '../../../server/utils/commandExecutor';
import { syntheticReq } from '../../../server/services/agentRunWorkerSupport';
import { bookCurrencyFrom } from '../../../lib/bookCurrency';
import { formatTzDate } from '../../../lib/calendarDate';

export const partnerBankImportSchema = z.object({
  fileNumber: z.string().trim().min(1).max(200).regex(/^[^/\s]+$/, 'Use a file number from files.upload'),
  accountId: z.string().trim().min(1).max(200),
}).strict();

export interface PartnerBankImportResult {
  fileNumber: string;
  accountId: string;
  fileName: string;
  rowCount: number;
  imported: number;
  skippedDuplicates: number;
}

function requireWriter(context: AgentGrantContext): void {
  if (!LEDGER_WRITER_ROLES.includes(context.role)) {
    throw new AgentGrantRefused('This person’s role cannot import bank lines for this grant', 403, 'ROLE_REQUIRED');
  }
  if (!grantMeetsTwoStep(context)) {
    throw new AgentGrantRefused('This workspace requires two-step sign-in. Ask an owner to sign in with two steps and connect this app again', 403, 'TWO_STEP_REQUIRED');
  }
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : formatTzDate(value, 'UTC');
  if (typeof value === 'object') {
    const obj = value as { result?: unknown; richText?: Array<{ text?: unknown }>; text?: unknown; error?: unknown };
    if ('result' in obj) return cellText(obj.result);
    if (Array.isArray(obj.richText)) return obj.richText.map(part => String(part?.text ?? '')).join('');
    if (typeof obj.text === 'string') return obj.text;
    if (typeof obj.error === 'string') throw new Error(`The spreadsheet has a cell error: ${obj.error}`);
    return '';
  }
  return String(value);
}

export const MAX_XLSX_UNPACKED_BYTES = 30 * 1024 * 1024;

/** Check the real inflated size of each entry, stopping at the cap before ExcelJS loads anything. */
function assertXlsxUnpackedWithinCap(bytes: Buffer): void {
  const tooLarge = (): never => { throw new Error('The Excel bank statement expands to too much data to open.'); };
  for (let eocd = bytes.length - 22; eocd >= Math.max(0, bytes.length - 65_557); eocd--) {
    if (bytes.readUInt32LE(eocd) !== 0x06054b50) continue;
    const count = bytes.readUInt16LE(eocd + 10);
    let offset = bytes.readUInt32LE(eocd + 16);
    let total = 0;
    for (let i = 0; i < count; i++) {
      if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) tooLarge();
      const method = bytes.readUInt16LE(offset + 10);
      const compressedSize = bytes.readUInt32LE(offset + 20);
      const claimedSize = bytes.readUInt32LE(offset + 24);
      if (compressedSize === 0xffffffff || claimedSize === 0xffffffff) tooLarge();
      const remaining = MAX_XLSX_UNPACKED_BYTES - total;
      if (claimedSize > remaining) tooLarge();
      const localOffset = bytes.readUInt32LE(offset + 42);
      if (localOffset === 0xffffffff || localOffset + 30 > bytes.length || bytes.readUInt32LE(localOffset) !== 0x04034b50) tooLarge();
      const localNameLength = bytes.readUInt16LE(localOffset + 26);
      const localExtraLength = bytes.readUInt16LE(localOffset + 28);
      const dataStart = localOffset + 30 + localNameLength + localExtraLength;
      if (dataStart + compressedSize > bytes.length) tooLarge();
      if (method === 0) {
        if (compressedSize > remaining) tooLarge();
        total += compressedSize;
      } else if (method === 8) {
        let inflated: Buffer;
        try {
          inflated = inflateRawSync(bytes.subarray(dataStart, dataStart + compressedSize), { maxOutputLength: remaining + 1 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === 'ERR_BUFFER_TOO_LARGE' || error instanceof RangeError) tooLarge();
          throw error;
        }
        if (inflated.length > remaining) tooLarge();
        total += inflated.length;
      } else tooLarge();
      const nameLength = bytes.readUInt16LE(offset + 28);
      const extraLength = bytes.readUInt16LE(offset + 30);
      const commentLength = bytes.readUInt16LE(offset + 32);
      offset += 46 + nameLength + extraLength + commentLength;
    }
    return;
  }
}

async function excelRows(bytes: Buffer): Promise<string[][]> {
  assertXlsxUnpackedWithinCap(bytes);
  const ExcelJS = await import('exceljs') as unknown as {
    Workbook?: new () => { worksheets: Array<{ eachRow: (cb: (row: { values?: unknown[] }) => void) => void }> };
    default?: { Workbook: new () => { worksheets: Array<{ eachRow: (cb: (row: { values?: unknown[] }) => void) => void }> } };
  };
  const WorkbookClass = ExcelJS.Workbook || ExcelJS.default?.Workbook;
  if (!WorkbookClass) throw new Error('The Excel reader is not available here.');
  const workbook = new WorkbookClass();
  const data = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  await (workbook as unknown as { xlsx: { load: (input: ArrayBuffer) => Promise<void> } }).xlsx.load(data);
  const sheet = workbook.worksheets[0];
  if (!sheet) return [];
  const rows: string[][] = [];
  sheet.eachRow(row => {
    if (rows.length >= MAX_STATEMENT_ROWS) throw new Error('The bank statement has too many rows to import.');
    const values = Array.isArray(row.values) ? row.values.slice(1) : [];
    rows.push(values.map(cellText));
  });
  return rows;
}

/** Read the kept statement bytes into statement lines; PDFs and pictures are refused with a clear message. */
export async function statementLinesFromFile(file: { name: string; mimeType?: string; fileUrl: string }, currency: string): Promise<ReturnType<typeof parseStatementRows>> {
  const name = file.name.toLowerCase();
  const mime = (file.mimeType || '').toLowerCase();
  const isXlsx = name.endsWith('.xlsx') || mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (name.endsWith('.xls') || mime === 'application/vnd.ms-excel') {
    throw new AgentGrantRefused('Save the Excel bank statement as .xlsx or .csv, then hand it in again.', 422, 'INVALID_INPUT');
  }
  if (!isXlsx && !(name.endsWith('.csv') || name.endsWith('.txt') || mime === 'text/csv' || mime === 'text/plain' || mime === 'application/csv')) {
    throw new AgentGrantRefused('A bank statement must be a CSV or Excel (.xlsx) file. A PDF or picture is not imported as a statement.', 422, 'INVALID_INPUT');
  }
  if (/\.(pdf|png|jpe?g|webp|gif|heic)$/i.test(name) || mime === 'application/pdf' || mime.startsWith('image/')) {
    throw new AgentGrantRefused('A bank statement must be a CSV or Excel (.xlsx) file. A PDF or picture is not imported as a statement.', 422, 'INVALID_INPUT');
  }
  const bytes = decodeStoredBytes(file.fileUrl);
  if (!bytes.length) throw new AgentGrantRefused('The handed-in statement has no readable bytes.', 422, 'INVALID_INPUT');
  if (bytes.length > PARTNER_FILE_UPLOAD_MAX_BYTES) throw new AgentGrantRefused('The bank statement is too large to import.', 413, 'INVALID_INPUT');
  if (isXlsx) {
    try {
      return parseStatementRows(await excelRows(bytes), currency);
    } catch (error) {
      if (error instanceof AgentGrantRefused) throw error;
      throw new AgentGrantRefused(error instanceof Error ? error.message : 'The Excel bank statement could not be read.', 422, 'INVALID_INPUT');
    }
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    assertReadableText(text, 'bank statement');
  } catch {
    throw new AgentGrantRefused('The bank statement is not readable UTF-8 text. Save it as a UTF-8 CSV or .xlsx file.', 422, 'INVALID_INPUT');
  }
  try {
    return parseStatementRows(parseCsvChecked(text), currency);
  } catch (error) {
    if (error instanceof AgentGrantRefused) throw error;
    throw new AgentGrantRefused(error instanceof Error ? error.message : 'The bank statement could not be read.', 422, 'INVALID_INPUT');
  }
}

export async function importPartnerBankStatement(
  db: Firestore,
  context: AgentGrantContext,
  rawInput: unknown,
  idempotencyKeyHeader: unknown,
  _now = Date.now(),
): Promise<PartnerBankImportResult> {
  const parsed = partnerBankImportSchema.safeParse(rawInput ?? {});
  if (!parsed.success) {
    throw new AgentGrantRefused('Give the fileNumber of the handed-in statement and the bank account id.', 400, 'INVALID_INPUT', parsed.error.issues);
  }
  requireWriter(context);
  const { fileNumber, accountId } = parsed.data;
  const file = await findPartnerFile(db, context, fileNumber);
  const accountSnap = await db.collection('chartAccounts').doc(accountId).get();
  const account = accountSnap.data() as { workspaceId?: string; type?: string; category?: string; role?: string; archived?: boolean; isArchived?: boolean; isActive?: boolean; currency?: string } | undefined;
  if (!accountSnap.exists || !account || account.workspaceId !== context.workspaceId || resolveAccountRole(account as never) !== 'cash' || account.archived || account.isArchived || account.isActive === false) {
    throw new AgentGrantRefused('Choose an active bank or cash account of these books.', 422, 'ACCOUNT_NOT_FOUND', { accountId });
  }
  const bookCurrency = bookCurrencyFrom(context.workspace) || '';
  const currency = String(account.currency || bookCurrency || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new AgentGrantRefused('These books have no currency set.', 422, 'CURRENCY_REQUIRED');
  const lines = await statementLinesFromFile(file, currency);
  const identities = statementIdentities(lines);
  const bankLines = lines.map((line, index) => ({
    id: `pimp_${crypto.createHash('sha256').update(`${fileNumber}\u001f${accountId}\u001f${index}`).digest('hex').slice(0, 20)}`,
    date: line.date,
    description: line.description.slice(0, 1000),
    amountCents: line.amountCents,
    ...(line.reference ? { reference: line.reference.slice(0, 200) } : {}),
    status: 'pending' as const,
    accountId,
    importIdentity: identities[index],
    importFile: file.name.slice(0, 200),
    importRow: index + 2,
  }));
  const definition = commandRegistry.get('journal.bulk');
  if (!definition) throw new AgentGrantRefused('Bank import is not available here.', 500, 'INTERNAL_ERROR');
  const header = typeof idempotencyKeyHeader === 'string' && idempotencyKeyHeader.trim().length >= 8 && idempotencyKeyHeader.trim().length <= 120
    ? idempotencyKeyHeader.trim() : `bank-${crypto.randomUUID()}`;
  const outcome = await runRegisteredCommand(
    syntheticReq(context.personId, header, { bankLines }),
    { definition, workspaceId: context.workspaceId, input: { bankLines } },
    { getDb: () => db },
  );
  if (!outcome.ok) throw new AgentGrantRefused(outcome.message, outcome.status, outcome.code ?? 'INVALID_INPUT', outcome.details);
  const data = (outcome.data ?? {}) as { bankLineCount?: number; skippedDuplicates?: number; body?: { skippedDuplicates?: number; bankLineCount?: number } };
  const skipped = data.skippedDuplicates ?? data.body?.skippedDuplicates ?? 0;
  const imported = data.bankLineCount ?? data.body?.bankLineCount ?? Math.max(0, lines.length - Number(skipped));
  return {
    fileNumber, accountId, fileName: file.name, rowCount: lines.length,
    imported: Number(imported),
    skippedDuplicates: Number(skipped),
  };
}
