/** A file for the AI setup, as text: Excel sheets become one CSV, text must be readable. Loaded when a file is picked. */
import { assertReadableText } from '../areas/banking/domain/bankCsvRows';
import { parseExcelToRows } from './excelExport';
import type { SetupFile } from './setupFiles';

export async function readSetupFile(file: File): Promise<SetupFile> {
  if (/\.xlsx?$/i.test(file.name)) {
    const rows = await parseExcelToRows(await file.arrayBuffer() as never);
    const cell = (value: unknown) => { const text = String(value ?? ''); return /[",\n;]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text; };
    return { name: file.name, text: (rows as unknown[][]).map(row => row.map(cell).join(',')).join('\n') };
  }
  const text = await file.text();
  assertReadableText(text);
  return { name: file.name, text };
}
