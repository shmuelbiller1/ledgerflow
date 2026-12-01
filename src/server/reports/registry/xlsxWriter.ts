/**
 * Zero-dependency OOXML `.xlsx` workbook writer for `ReportOutput` (`#1073 §6 RPT-1`, `AUD-01`).
 *
 * Kept out of `src/server/reports/registry/index.ts` so browser views never pull `node:zlib`
 * into client bundles, and avoids importing `exceljs` on the server so `build/server.cjs`
 * and `build/api.cjs` stay compact.
 */
import { crc32, deflateRawSync } from 'node:zlib';
import { currencyDigits, minorToMajor } from '../../../lib/currencyMinorUnits';
import { describeProvenance } from '../../../lib/reportProvenance';
import type { ReportColumnSpec, ReportOutput } from './types';

function zipParts(entries: ReadonlyArray<[string, string]>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of entries) {
    const raw = Buffer.from(content, 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const sum = crc32(raw) >>> 0;
    const comp = deflateRawSync(raw);

    const lh = Buffer.alloc(30 + nameBuf.length);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(0x21, 12);
    lh.writeUInt32LE(sum, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(lh, 30);
    locals.push(lh, comp);

    const ch = Buffer.alloc(46 + nameBuf.length);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(sum, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    nameBuf.copy(ch, 46);
    centrals.push(ch);

    offset += lh.length + comp.length;
  }

  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, eocd]);
}

function xmlEsc(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 0x09 || c === 0x0a || c === 0x0d || c >= 0x20) out += raw[i];
  }
  return out
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeText(v: string): string {
  if (!v) return '';
  const ch = v[0];
  if (ch === '=' || ch === '+' || ch === '@' || ch === '\t' || ch === '\r') return `'${v}`;
  if (ch === '-' && !/^-\d+(?:\.\d+)?$/.test(v)) return `'${v}`;
  return v;
}

function colRef(idx: number): string {
  let n = idx + 1;
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// Style indices: 0=text, 1=header, 2=money, 3=int, 4=pct, 5=boldText, 6=boldMoney, 7=boldInt, 8=boldPct
type CellSpec = [kind: 's' | 'n' | 'e', val: string | number, style: number];

function cellXml(rowNum: number, cIdx: number, [kind, val, style]: CellSpec): string {
  const r = `${colRef(cIdx)}${rowNum}`;
  if (kind === 'e' || val === '') return style ? `<c r="${r}" s="${style}"/>` : '';
  if (kind === 'n' && typeof val === 'number' && Number.isFinite(val)) {
    return `<c r="${r}" s="${style}"><v>${val}</v></c>`;
  }
  const str = String(val);
  const preserve = /^\s|\s$|\n/.test(str) ? ' xml:space="preserve"' : '';
  return `<c r="${r}" s="${style}" t="inlineStr"><is><t${preserve}>${xmlEsc(safeText(str))}</t></is></c>`;
}

function sheetXml(rows: readonly (readonly CellSpec[])[], rtl: boolean, cols: number): string {
  const colsTag =
    cols > 0
      ? `<cols>${Array.from({ length: cols }, (_, i) => `<col min="${i + 1}" max="${i + 1}" width="${i === 0 ? 32 : 18}" customWidth="1"/>`).join('')}</cols>`
      : '';
  const body = rows
    .map((cells, rIdx) => `<row r="${rIdx + 1}">${cells.map((c, cIdx) => cellXml(rIdx + 1, cIdx, c)).join('')}</row>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"${rtl ? ' rightToLeft="1"' : ''}/></sheetViews>${colsTag}<sheetData>${body}</sheetData></worksheet>`;
}

function mapCell(
  raw: string | number | null | undefined,
  col: ReportColumnSpec,
  ccy: string,
  bold: boolean,
  depth = 0,
): CellSpec {
  if (raw === null || raw === undefined || raw === '') return ['e', '', bold ? 5 : 0];
  if (col.kind === 'money_cents') {
    const n = Number(raw);
    if (Number.isFinite(n)) return ['n', minorToMajor(n, ccy), bold ? 6 : 2];
  }
  if (col.kind === 'integer') {
    const n = Number(raw);
    if (Number.isFinite(n)) return ['n', Math.trunc(n), bold ? 7 : 3];
  }
  if (col.kind === 'percent_bps') {
    const n = Number(raw);
    if (Number.isFinite(n)) return ['n', n / 10000, bold ? 8 : 4];
  }
  return ['s', depth > 0 ? `${'  '.repeat(depth)}${String(raw)}` : String(raw), bold ? 5 : 0];
}

function stylesXml(ccy: string): string {
  const d = currencyDigits(ccy);
  const fmt = d === 0 ? '#,##0' : `#,##0.${'0'.repeat(d)}`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="${fmt}"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="thin"/><bottom style="double"/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="9"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="10" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyNumberFormat="1"/><xf numFmtId="3" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyNumberFormat="1"/><xf numFmtId="10" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyNumberFormat="1"/></cellXfs></styleSheet>`;
}

export function formatRegisteredReportXlsx(output: ReportOutput, locale: 'en' | 'he' = 'en'): Buffer {
  const rtl = locale === 'he';
  const ccy = output.scope.baseCurrency;
  const title = rtl && output.titleHe ? output.titleHe : output.title;

  const rows: CellSpec[][] = [
    output.columns.map(col => ['s', rtl && col.headerHe ? col.headerHe : col.header, 1]),
  ];
  for (const row of output.rows) {
    const bold = row.emphasis === 'total' || row.emphasis === 'subtotal';
    rows.push(
      output.columns.map((col, idx) =>
        mapCell(row.cells[col.id], col, ccy, bold, idx === 0 && row.depth && row.depth > 0 ? row.depth : 0),
      ),
    );
  }
  if (output.totals) {
    rows.push(
      output.columns.map((col, idx) => {
        const v = output.totals?.[col.id];
        if (idx === 0 && (v === undefined || v === null || v === '')) {
          return ['s', rtl ? 'סה״כ' : 'Total', 5];
        }
        return mapCell(v, col, ccy, true, 0);
      }),
    );
  }

  const period = output.scope.period
    ? [output.scope.period.startDate, output.scope.period.endDate || output.scope.period.asOfDate].filter(Boolean).join(' → ')
    : 'All dates';
  const prov = describeProvenance(output.provenance);
  const summary: CellSpec[][] = (
    [
      ['Report ID', output.reportId],
      ['Title', title],
      ['Workspace ID', output.scope.workspaceId],
      ['Base Currency', ccy],
      ['Accounting Basis', output.scope.basis],
      ['Period', period],
      ['Generated At', output.generatedAt],
      ['Provenance', `${prov.headline} — ${prov.detail}`],
    ] as const
  ).map(([k, v]) => [
    ['s', k, 1],
    ['s', v, 0],
  ]);

  const ns = 'http://schemas.openxmlformats.org';
  return zipParts([
    [
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    ],
    [
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    ],
    [
      'xl/workbook.xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${ns}/spreadsheetml/2006/main" xmlns:r="${ns}/officeDocument/2006/relationships"><sheets><sheet name="${xmlEsc(rtl ? 'דוח' : 'Report')}" sheetId="1" r:id="rId1"/><sheet name="${xmlEsc(rtl ? 'תקציר' : 'Summary')}" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    ],
    [
      'xl/_rels/workbook.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${ns}/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${ns}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    ],
    ['xl/styles.xml', stylesXml(ccy)],
    ['xl/worksheets/sheet1.xml', sheetXml(rows, rtl, output.columns.length)],
    ['xl/worksheets/sheet2.xml', sheetXml(summary, rtl, 2)],
  ]);
}
